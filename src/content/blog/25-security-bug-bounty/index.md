---
title: "Making $1000 for finding security bugs as a backend developer"
summary: "I opened DevTools on an AI chatbot website out of curiosity, and found public database tables with millions of user messages, plus an API where any logged-in user could act as any other user."
date: "January 20 2026"
image: "./cover.png"
draft: false
tags:

- Security
- Backend

---

> **Note:** I first posted this on [Medium](https://not-afraid.medium.com/accidentally-making-1000-for-finding-security-bugs-as-a-backend-developer-3e562c77eefc) in January 2026. I found and reported these bugs around May–June 2025. All of them have been fixed since then. I am not naming the company.

![Public database tables, an API that returned another user's chats for my token, and $1000 in bug bounty.](./cover.png)

In 2025, I came across a website: an AI friend, chatbot type.

I had never worked with streaming responses from an LLM to a frontend, so I got curious about how their backend worked.

I have a habit (learnt from the legend [Hussein Nasser](https://www.youtube.com/@hnasr)) of opening DevTools on websites I find interesting. I look at the HTTP requests, which auth mechanism they use (JWT, cookies, etc.), how their APIs are designed, and so on.

It was a React frontend and a FastAPI backend. They used Supabase for sign-up, sign-in and auth, and Server-Sent Events (SSE) to stream chat messages from the AI.

### Supabase tables open to anyone

Around the same time, there was a trend on X where people were roasting vibe-coded apps that leaked privileged Supabase JWTs, or had tables with no RLS (row-level security), so anyone could query them.

So I gave it a try, hoping to find something. I took their Supabase JWT and endpoint, and made a request to `/rest/v1` with Postman. Their table schema was public (that is common). Then I went a step further and wrote a small bash script to check, table by table, which ones I could read:

```bash
for table in $(cat tables.txt); do
  curl -H '<bearer-token>' "<supabase-endpoint>/rest/v1/$table?limit=1"
done
```

Out of a few dozen tables, about 10 were readable by anyone. The most interesting ones were `users`, `messages` and `attachment`. Their primary keys were `INT`, so it was easy to guess how many rows they had. They were in the millions. 😰

This meant an attacker could see all the users, their messages, and even the photos they had uploaded. This is why people say: don't share anything personal on random websites.

At this point I knew this website had very serious security issues. I found the founders on social media, and sent them an email reporting the vulnerability. After 2–3 follow-ups, they replied that they were looking into it.

Later they made the tables private. All good.

### Gaps in the backend auth

I work with JWTs every day, so I wanted to dig into their APIs, which used the JWT that Supabase issues when you log in with Google. In the backend and in Supabase, each user is identified by a UUID.

The backend had several serious issues:

- **Private APIs in a public OpenAPI spec.** A legacy backend had its OpenAPI spec open to anyone. It listed APIs that were not meant to be public, for example one that bypassed the paywall for a user by making them a temporary admin. I assume these were for internal testing.
- **IDOR (insecure direct object reference).** With any valid token, you could read any user's data. So if I logged in and got my own token, I could use it to read anyone else's chats, profile and uploaded photos. How do you get another user's UUID? Anyone can create an AI character on the platform and publish it, and there are thousands of them. The API response for each character included its owner's UUID. ☠️
- **Edit any message.** The edit message API only needed a message ID (an `INT` primary key, remember) and any valid token. It did not check whether the message belonged to the user who owned the token.
- **Uploaded photos with no auth.** Photos were stored in object storage, named with the current timestamp in nanoseconds plus some random characters, so you could not guess the names. But the `attachment` table was public and had the links, and anyone with a link could open the photo without logging in. 💀

So anything you could do in your own account (send messages, upload photos, see photos, read chat history), you could also do in any other user's account, as long as you had their user ID.

I reported all of this, and asked if they had a bug bounty. Their reply:

> We can give a bounty of $500. We are capping it at $500 because we are already aware of the bugs and working to fix it.

Already aware. 💀 If you follow bug bounty hunters, you know bugs like these are usually worth at least a few thousand dollars. But it is what it is.

After they fixed these, I reported two more issues, which brought the total bounty to $1000.

### My thoughts

As a backend developer, I think these bugs were quite easy to find. I don't know how they reached production. I would say I got lucky.

Folks, don't trust new websites blindly. And for god's sake, do not upload anything personal to them. Use a temporary or alternate email to sign up. You never know what is happening behind the scenes.

Until next time.
