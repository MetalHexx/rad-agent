# Pictures for the changelog

A picture earns its place when it proves the headline: a screen the reader would not picture from a sentence. At most two. Ask first, and never take one the user did not agree to.

## Offer

One question: "Want to take a picture or two of the change, and shall I walk you through it?" Suggest the one or two moments that prove the headline (for example the panel where the new thing lives, and the before and after of its key action). If they already have images, ask for the file paths and go to "Read it".

## Walk them through it

One action per message, three bullets at most, ending "Tell me when you're done."

1. **A fresh environment.** Open the app with the `rad-agent-dev` skill: `node .claude/skills/rad-agent-dev/scripts/dev.mjs run pristine` for a first-time user, with `--cwd <folder>` to start in a throwaway repo. Every run gets a fresh state folder, so nothing of theirs shows. Team features need a throwaway private repo and two GitHub accounts, as in [by-eye-checks.md](by-eye-checks.md).
2. **Set the scene.** A dark theme, a wide terminal (about 120 columns), a larger font. Do not capture a window with chat history behind it.
3. **Get to the moment.** Say what to open, type and look for.
4. **Capture a region,** not the whole screen: Win+Shift+S on Windows, Shift+Cmd+4 on macOS. Save it outside the repo and tell me the full path.

## Read it

Open each image yourself and look for anything private: an email address, a token, a real home folder or machine name, a repo or account that is not meant to be public, text from a real chat. Say what you see, and what you would crop. Names that remain (their GitHub accounts, a demo intent) are shown to the user for a yes before the image is used.

## Put it in

- Crop and pad with any local tool (Python with PIL if it is there, or have the user crop with their snipping tool). Add no dependency to the repo.
- Save as `assets/changelog/X.Y.Z-what.png`. Aim for 100 KB and keep it under 300 KB; scale a very large one down to 1400 pixels wide.
- Add the `<img>` block from the template in [changelog.md](changelog.md) with alt text that says what the picture shows, and a one-line caption.
- Run `npm run changelog:check`. The picture is committed with the release.
