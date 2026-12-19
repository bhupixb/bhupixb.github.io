import { getCollection } from "astro:content"

export async function getPublished<C extends "blog" | "projects">(collection: C) {
  const entries = await getCollection(collection, ({ data }) => !data.draft)
  return entries.sort((a, b) => b.data.date.getTime() - a.data.date.getTime())
}

// Blog posts for the main lists: published, and not part of a series.
export async function getListedPosts() {
  return (await getPublished("blog")).filter((post) => !post.data.series)
}
