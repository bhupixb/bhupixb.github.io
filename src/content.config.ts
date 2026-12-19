import { defineCollection } from "astro:content"
import { glob } from "astro/loaders"
import { z } from "astro/zod"

// Read a date like "November 10 2026" as midnight UTC. z.coerce.date() uses the
// machine's time zone, so a build in IST showed every date one day early.
const utcDate = z.union([z.date(), z.string()]).transform((value, ctx) => {
  if (value instanceof Date) return value
  const date = new Date(`${value} UTC`)
  if (Number.isNaN(date.getTime())) {
    ctx.addIssue({ code: "custom", message: `Invalid date: ${value}` })
    return z.NEVER
  }
  return date
})

const work = defineCollection({
  loader: glob({ base: "./src/content/work", pattern: "**/*.md" }),
  schema: z.object({
    company: z.string(),
    role: z.string().optional(),
    dateStart: utcDate,
    dateEnd: z.union([z.literal("Present"), utcDate]),
  }),
})

const blog = defineCollection({
  loader: glob({ base: "./src/content/blog", pattern: "**/index.{md,mdx}" }),
  schema: ({ image }) => z.object({
    title: z.string(),
    summary: z.string(),
    image: image().optional(),
    date: utcDate,
    tags: z.array(z.string()),
    draft: z.boolean().optional(),
    // Shown under "Selected writing" on the home page.
    featured: z.boolean().optional(),
    // Posts in a series (such as "weekly-reads") are left out of the main post lists.
    series: z.string().optional(),
  }),
})

const projects = defineCollection({
  loader: glob({ base: "./src/content/projects", pattern: "**/*.{md,mdx}" }),
  schema: z.object({
    title: z.string(),
    summary: z.string(),
    date: utcDate,
    tags: z.array(z.string()),
    draft: z.boolean().optional(),
    demoUrl: z.string().optional(),
    repoUrl: z.string().optional(),
  }),
})

export const collections = { work, blog, projects }
