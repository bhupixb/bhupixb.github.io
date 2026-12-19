---
title: "Why our CI builds spent most of their time saving Podman layers"
summary: "A one-file RUN step was taking minutes because rootless Podman was comparing every file in the image to find what changed. Moving Podman's storage to an emptyDir volume brought that commit time down to about a second."
date: "December 17 2026"
draft: false
featured: true
tags:
- Podman
- CI
- Kubernetes
- Containers
---

Lately, I have been trying to cut down our CI build times and fix places where we were losing time for no good reason. I passed our GitHub Actions runner logs to Claude and asked it to break down where the time was going.

A `RUN npm ci` step was taking around 15 minutes on the CI runner, even though npm reported finishing the install in about 2 minutes. When I ran the same build on my local Mac, it took roughly 2 minutes. A Mac has better hardware, of course, but a difference of more than 5x did not make sense.

Other steps in the same build looked even more odd. `npm run build` finished in 11 seconds, yet the Podman build step around it took almost 9 minutes. 

This step took 6.4 minutes:

```dockerfile
RUN rm -v src/config.json && echo "$CONFIG" > src/config.json

```

All it does is replace one small file. The `rm -v` output appeared right away, and then nothing happened for more than six minutes. I could not see why a step running `rm` and `echo` would take that long, so I added debug logs to our CI workflow to trace each step and see where the time was going.

### What the logs showed

Other steps that barely touch the filesystem were taking minutes too:

| Step | Time taken |
| --- | --- |
| `ARG CONFIG` | ~2 min |
| `WORKDIR /app` | ~2 min |
| `RUN chmod o+rwx <dir>` | 8 to 15 min |
| `RUN npm ci` | npm reported "added 1228 packages in 2m", but the step finished ~13 min later |

The commands themselves were fast. The time was being spent around them, either while Podman saved the step as a new layer or while the step waited before starting or finishing.

I also noticed another pattern. Four separate image builds running in parallel finished their steps in the exact same second, several times in a row (at `18:24:16`, `18:26:30`, and `18:35:05`). Independent builds should not finish together like that, which meant they were waiting on the same thing.

When we added up the step timings across several CI runs, layer handling (saving layers, gaps between steps, and final commits) took 60% to 67% of the total image build time. The commands themselves took only 5% to 10%. Even builds where every step was a cache hit would sometimes sit stuck for minutes on `using cache`.

### Our CI setup and where Podman stored its files

Our CI runs on GitHub Actions self-hosted runners on Kubernetes, managed by Actions Runner Controller. Each job gets a fresh runner pod and runs as a non-root user, `runner` (uid 1001), so Podman runs in rootless mode. A single job often builds multiple container images in parallel using `podman build --layers`.

By default, rootless Podman keeps its images and layers in its storage directory (called the *graph root*):

```bash
/home/runner/.local/share/containers/storage

```

Our runner pod did not have a volume mounted at that path. Because of that, Podman stored everything on the pod's root filesystem, which is itself an `overlayfs` (the containerd snapshot of the runner container).

When I checked the debug logs we added, Podman printed this error:

```log
Unable to create kernel-style whiteout: operation not permitted

```

(Whiteouts are special marker files that `overlayfs` uses to record deleted files.)

Because the kernel overlay check failed, Podman fell back to `fuse-overlayfs`, a userspace implementation that runs as a separate FUSE process. During a build, I saw up to 5 `fuse-overlayfs` processes running at once. Running `podman info` showed:

```json
{
  "Backing Filesystem": "overlayfs",
  "Native Overlay Diff": "false"
}

```

The debug log also printed `backingFs=overlayfs, projectQuotaSupported=false, useNativeDiff=false`. The problem was running `overlayfs` on top of another `overlayfs` backing filesystem.

I did not know much about `overlayfs` or Podman's storage internals before this, so I took Claude's help to read through the debug logs and understand where the time was going. That is how I found out how Podman handles layers and why `Native Overlay Diff: false` was causing the slowdown.

### How a RUN step becomes a layer

When Podman runs a `RUN` step, it starts a temporary container. All the layers already built for the image are mounted read-only as "lower" directories, and an empty "upper" directory takes any writes made by the command. Inside the container, you see a merged view of both:

![Side view of a RUN step: three read-only lower layers (base image, app source, and node_modules with about 85,000 files) sit under a thin read-write upper dir. The upper dir holds one file, src/config.json, which is the whole change. The command sees all layers merged into one folder tree.](./overlay-layers.png)

Once the command finishes, Podman (via Buildah) commits the changes as a new layer. To do that, it needs to know which files were added, modified, or deleted. It has two ways to find out:

* **Native diff:** Podman relies on the fact that the upper directory already holds only the files that changed. It reads the upper directory and packs those files into the new layer. The cost depends on the size of the change, so one changed file means one file to read.
* **Naive diff:** This is the fallback in `containers/storage` (the storage library Podman uses) when native diff is disabled. It mounts both the parent layer and the new layer, walks both full directory trees, runs `lstat` and reads extended attributes on every file, and compares the two trees. Here, the cost depends on the total number of files in the image, not on how many files changed. In our setup, every one of those filesystem calls also went through FUSE.

![Native diff reads the one file in the upper dir and makes the new layer in about 1 second. Naive diff walks every file in the parent layer and the new layer through FUSE, runs lstat and reads xattrs on each entry, and compares them to find the same one file. It takes about 127 seconds on a 75,000-file image.](./native-vs-naive-diff.png)

With naive diff, even a step that edits one file or runs `chmod` on a single folder has to walk every file below it: the base image, `node_modules`, and any dependency caches from earlier layers.

Those file counts add up fast. A `node_modules` folder with around 1,200 packages can easily have ~85,000 files, and a JVM dependency cache like Gradle can hold 65,000+ files. Every layer committed on top of `node_modules` was walking all of those files twice, so every `npm ci` or dependency install made every step after it slower.

### Why one slow layer stalls every other build

Naive diff explained the slow commits, not why four independent builds finished in the exact same second or why `ARG`, `WORKDIR`, and cache hits took minutes without walking any files. That came from lock contention.

All parallel builds inside a runner pod share a single Podman store. While `containers/storage` computes a layer diff, it holds the layer store's write lock (`store.Diff()` acquires it through `startWriting()` and holds it until the diff stream closes). Any other build that needs the store has to wait in line:

![Timeline of four parallel builds. Their RUN commands run at the same time. Build A then holds the storage lock for its diff, build B waits and then holds it for its own diff, and builds C (WORKDIR) and D (using cache) wait the whole time and finish in the same second when B releases the lock.](./lock-contention.png)

The `RUN` commands execute in parallel, while their commits and store operations happen one at a time.

Because of that lock:

* Four builds finished in the same second because they were queued behind the same slow diff, and once the lock was released, their quick operations finished right away.
* Metadata steps like `ARG` and `WORKDIR`, along with cache hits (`using cache`), were not doing a file walk of their own. They were blocked waiting for another build to release the storage lock.
* When using a remote registry cache with `--cache-from` and `--cache-to`, Podman reads each new layer again to push it under that same lock, which holds up other builds even longer.

The runner machine itself was barely busy. During these slow commits, disk IO pressure was almost zero and the CPU was 85% to 93% idle. The builds were waiting on FUSE file walks and the storage lock, not on CPU or disk.

### Testing the theory with benchmarks

To verify this, I ran a few controlled tests inside a runner pod.

First, I tried a small build using `node:22.18.0-bookworm-slim` (about 7,600 files) with a single step: `RUN echo one > /one`. With Podman storage on the pod's root filesystem, committing that 2 KB layer took 25 seconds. When I pointed Podman's storage to `tmpfs`, native diff turned on and the same commit took under 1 second.

Next, I ran a larger benchmark on the same base image to compare how file count versus file size affected commit times:

| Step | Storage on pod root (`overlayfs`) | Storage on `tmpfs` |
| --- | --- | --- |
| Add 50,000 small files | 63 s | 16 s |
| Add one 300 MB file | 66 s | 14 s |
| `echo one > /one` | 57 s | 3 s |
| `echo two > /two` | 62 s | 2 s |
| Total | 255 s | 38 s |

In the 300 MB file row, writing one 300 MB file on the pod root took almost as long as writing a few bytes with `echo`. The size of the change barely mattered because the size of the existing file tree took up all the time. On `tmpfs` with native diff enabled, the 300 MB file took longer than the tiny files, which makes sense. I also tried explicitly switching between the `overlay` and `fuse-overlayfs` storage drivers on the pod root, and both took ~60 seconds per layer because both ended up on `fuse-overlayfs`.

Using `tmpfs` proved the point, but we did not want to spend runner RAM on container layers. I wanted to check if a regular Kubernetes `emptyDir` volume backed by the node's disk would give the same speedup.

I ran a Kubernetes Job on an actual runner node as user `runner`, comparing two Podman stores in the same pod: one on the pod root (`overlayfs`) and one on an `emptyDir` volume (backed by the node's `ext4` disk). For this test, I used a larger base image with 75,000 files (3.1 GB):

| Metric / Step | Store on pod root (`overlayfs`) | Store on `emptyDir` (`ext4` node disk) |
| --- | --- | --- |
| Backing filesystem / Native diff | `overlayfs` / `false` | `extfs` / `true` |
| `fuse-overlayfs` processes | up to 5 | 0 |
| `echo one > /one` | 127 s | 1 s |
| `echo two > /two` | 126 s | under 1 s |
| Add 50,000 small files | 174 s | 17 s |
| `echo three > /three` | 174 s | 2 s |
| Total build | 603 s | 22 s |

![Bar chart of the same build with Podman storage on the pod root versus an emptyDir volume: echo one 127 s vs 1 s, echo two 126 s vs under 1 s, add 50,000 small files 174 s vs 17 s, echo three 174 s vs 2 s. The whole build went from 603 s to 22 s.](./benchmark-emptydir.png)

The build dropped from 10 minutes to 22 seconds, and the one-file commits went from over two minutes down to about a second.

### The fix

An `emptyDir` volume is a directory created on the Kubernetes node's disk for the lifetime of a pod. Because the node disk uses `ext4` instead of `overlayfs`, mounting an `emptyDir` at Podman's storage path lets Podman use the kernel's native overlay driver directly without starting `fuse-overlayfs`.

Here is the volume configuration we added to the runner pod spec in our Actions Runner Controller Helm values:

```yaml
template:
  spec:
    volumes:
      - name: podman-storage
        emptyDir: {}
    containers:
      - name: runner
        volumeMounts:
          - name: podman-storage
            mountPath: /home/runner/.local/share/containers

```

Podman still runs rootless as user `runner`, and no `hostPath` mounts are needed.

#### One gotcha to watch out for

We ran into a permissions issue during testing. If `/home/runner/.local/share/containers` does not already exist in the runner container image, Kubernetes creates the missing parent folders (`~/.local` and `~/.local/share`) owned by `root:root` with mode `755`. When that happens, the `runner` user can no longer write to `~/.local/bin`, which breaks tools like `pip --user` and `pipx`.

To avoid this, create the folder in your runner image and give ownership to the runner user (`docker` is the default group for the `runner` user in the standard GitHub runner image, so adjust this if your image uses a different group):

```dockerfile
RUN mkdir -p /home/runner/.local/share/containers \
    && chown -R runner:docker /home/runner/.local

```

Roll out the runner image change first, and update the pod template after it.

### Verifying the fix and the impact

Once rolled out, you can check that a runner is using native diff by running this inside a CI job:

```bash
podman info --format '{{json .Store.GraphStatus}}'

```

You should see `"Backing Filesystem":"extfs"` and `"Native Overlay Diff":"true"`, and no `fuse-overlayfs` processes during builds.

After we rolled this out to our live runners, single-file layer commits dropped from minutes to about a second, and parallel builds stopped stalling behind the storage lock. Most of our build time now goes into actual compilation and dependency installs instead of Podman walking directory trees.

### TL;DR

If you run Podman inside a Kubernetes pod to build container images:

1. Run `podman info` inside a runner and make sure `"Native Overlay Diff"` is `"true"`.
2. Do not let Podman write its container storage (graph root) to the pod's root filesystem, which is usually `overlayfs`.
3. Mount an `emptyDir` volume at Podman's storage path (`/home/runner/.local/share/containers` for rootless Podman) and create that folder in your runner image with the right ownership so Kubernetes does not create root-owned parent folders.
