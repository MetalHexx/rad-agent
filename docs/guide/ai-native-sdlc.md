# The AI-native SDLC

Rad Agent is built around one way of delivering software, from what a product owner wants to how it behaves
in production. This page explains it. There's nothing to install yet, and the rest of the guide builds on it.

## Where the time goes now

Say you run an online shop, and you want customers to be able to save a search and run it again. With a
coding agent, an engineer can have that working in an afternoon.

Here is the rest of its life. The ticket sits in the backlog for two weeks before anybody agrees it's worth
doing. It says "add saved searches", so the engineer stops to ask how many a customer can keep, and waits a
day for the answer. The pull request waits three days for a reviewer, who wasn't in any of those
conversations and asks the same questions again. Then it waits for the next release.

One afternoon of that was writing code. Halve it, and customers still get the feature in the same week. The
time is in agreeing, explaining and waiting, and those are the parts an AI-native SDLC works on.

## What changes

### Each step leaves something the next one can start from

Most of what a team knows about a feature is in people's heads, in a chat, or in a meeting nobody wrote up.
The next person has to ask for it again, and an agent never sees it.

So each step ends in something kept in git: a short document, or the code itself. Whoever comes next, a
person or an agent, starts by reading it. In a year, when somebody wonders why customers can keep only 20
searches, the answer is still there.

### Each step ends in a decision

An agent can write a spec in a few minutes. It can't know whether that's what your customers need, and it
can't answer for it afterwards. So the agent asks, drafts, checks and sums up, and the person whose job it is
reads the result and accepts it, asks for changes or turns it down.

A change of mind costs more the later it comes. Rewording an intent takes a minute. Taking back a feature
takes another release, and a note to the customers who had started using it.

### It's a loop

Once people use a feature, you learn things no plan could have told you: what breaks, what they ask support
about, what they do with it that you never expected. When one of those needs work it becomes a new intent,
and goes around again with the whole record behind it.

## The six steps

| Step | What the agent prepares | Who works with it | Who decides | Today |
|---|---|---|---|---|
| [Intent](intent.md) | A page on what you want, and why | Product owner, or anyone with an idea | Product owner | **Live** |
| [Spec](spec.md) | Exactly what will be built | Product owner | Product owner | Coming soon |
| [Plan](plan.md) | The repos, the order and the risks | Engineer | Engineer | Coming soon |
| [Change](change.md) | The code and its tests, repo by repo | Engineer | Reviewer | Coming soon |
| [Release](release.md) | What is going out, and what was checked | Release manager | Release manager | Coming soon |
| [Production signal](production-signal.md) | What happened, and who it affects | On-call | On-call | Coming soon |

## One feature, all the way through

The shop sells parts to garages, and the feature is saved searches. Rad Agent does the first step today. The
other five are described here the way they're meant to work.

### 1. Intent

**Live.** The product owner tells the agent what they've noticed. It asks a few questions and writes up the
answers. Here is part of the intent:

> **Problem:** Garages look for the same parts every week, and type the whole search again each time.
>
> **Outcome:** A garage can get back to a search it has done before in one click.
>
> **Left out:** Sharing searches between garages.
>
> **Open questions:** How many searches would a garage want to keep?

There's no button in it and no database. The product owner is deciding whether this is worth doing, and that
depends on the problem. What it looks like and how it's built can wait, which leaves room for a better answer
than the first one somebody thought of.

### 2. Spec

**Coming soon.** The agent starts from the accepted intent, and works out with the product owner exactly what
a garage will get:

> - A garage can save any search and give it a name.
> - Running a saved search shows today's prices and stock.
> - A garage can keep 20. To save another, it removes one first.
> - Only the garage that saved a search can see it.

The open question has its answer. Two people could read this and test for the same things, which they couldn't
have done with the intent. How to build it is still open.

### 3. Plan

**Coming soon.** An engineer works out with the agent how to build it, before there is any code:

> 1. `shop-api`: store saved searches for each garage, and enforce the limit of 20.
> 2. `shop-web`: a Save button beside the results, and a list of saved searches. Needs step 1 first.
>
> **Risk:** Opening the list could run 20 searches at once. Run one only when somebody clicks it.

Now there are two repos, an order, and the thing most likely to go wrong. If a third repo turns out to use the
same search, adding it here costs a line. Finding it in review means building part of the change again. A
[repo registry](repo-registry.md) is how the agent knows what else to check, and that part works today.

### 4. Change

**Coming soon.** The agent writes the code and its tests, with one pull request for each repo, and checks them
against the spec. Each pull request links back to the plan, the spec and the intent.

The reviewer is somebody other than the engineer who drove the change. They weren't in the earlier
conversations, but what the code should do, and why, is a click away. They decide whether it does that, and
whether the team can live with the code for years.

### 5. Release

**Coming soon.** Saved searches need both changes, so they go out together. The agent gathers what's in the
release, who reviewed it and what was tested, and the release manager decides whether it's ready. They might
turn it on for ten garages first, and for the rest a week later.

### 6. Production signal

**Coming soon.** Within a month, support is hearing from garages that have run out of saved searches. The agent
looks at how they're being used and finds the reason: garages save one for each customer's car, which nobody
had in mind.

Nothing is broken. The spec said 20, and 20 is what was built. Whoever is on call decides it's worth acting on,
so it becomes a new intent, *Garages keep a search for each customer's car*. The product owner can look up why
the limit was 20 before deciding what to do about it.

## A team, or just you

The decisions belong to roles, and your team chooses who holds them. In a small team, the engineer who decides
on plans might be the release manager too. The only role Rad Agent acts on today is product owner, because
deciding on an intent is the only decision it has so far.

On your own, you hold them all, and the steps still earn their place. Writing the intent first makes you ask
whether the idea is worth building while it costs nothing to drop. The record tells the agent what you were
thinking, and reminds you in three months.

## What you can do today

You can take an idea to an accepted intent. You write it with the agent and submit it, and a product owner
accepts it, requests changes or declines it. When you're the product owner yourself, you accept your own.

Rad Agent doesn't start the spec for you yet. From an accepted intent, carry on with the process you have now:
link to it from the ticket, bring it to planning, or have the agent read it when you start coding.

Next, [getting started](getting-started.md) installs Rad Agent and signs you in, so you can try it.
