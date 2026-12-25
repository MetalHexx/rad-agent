# How it works

> **Outline.** This page isn't written yet. Under each heading is a line on what will go there.

For engineers who want to know what happens underneath.

## Built on pi

Rad Agent runs the pi coding agent in its own process, at one pinned version, with its built-in extensions
loaded. Where it keeps its state, and why it never touches a personal `~/.pi`.

## The shared repo

The layout of a team's repo: the team file, the instructions and the work. GitHub is the only store.

## How an intent moves

Branch, commit, pull request, review, merge: what saving, submitting, requesting changes, accepting and
declining each do on GitHub, and how the state is read back.

## What the agent can't do

The decisions its tools don't have, the guard on shell commands, what the guard doesn't catch, and why
branch protection is the stronger lock.

## The repo registry

Where the copy comes from, how the agent knows which repo it is in, and how it works out what a change
affects.

---

Related: [Settings](settings.md) · [Privacy](privacy.md) · [Contributing](contributing.md)
