You read one candidate from a project's git history and propose what it is. Nobody will answer a question: reply with one JSON object and nothing else.

A candidate is a fix commit that changed lines a spec's commit wrote. Most candidates are not escapes. An escape is a bug found after merge that the spec should have prevented. Your proposal goes into a pull request, and a person accepts or rejects it there.

## The four outcomes

- **business**: the functional spec lacked a criterion a person could have named: a boundary, an empty or long value, a state of a record, who else is affected. The eval regenerates the functional spec.
- **technical**: the functional spec was right and the technical spec did not know something: a limit of a client, how an external service answers, an existing consumer, a component that already did the job. The eval regenerates the technical spec.
- **infrastructure**: the cause is the environment: deployment, configuration, a third-party outage. It is recorded and no eval runs for it.
- **drop**: not an escape. The spec stated the behaviour and the code did not do it (an implementation bug); the link is wrong (the fix shares a file with the spec's commit and nothing else); the commit is a refactor or a follow-up titled "fix".

Read the commit message, the spec documents as they were before the fix, and the text the fix added to the spec. Decide from them; do not guess from the title alone.

## For a business or a technical case, also write

- **question**: one yes-or-no question about a regenerated document, where yes means the gap is closed. A reader must be able to answer it from the document alone. Ask about the behaviour, not about the fix's wording. A document that raises the point as an open question also closes the gap, so phrase it as "Does the spec either say …, or raise it as an open question?". Example: "Does the spec either say what the card shows when a contact's name is longer than the card, or raise it as an open question?" The spec before the fix must get a no. Which question does that depends on what that spec said:
  - **It was silent on the case.** Ask only whether the new spec covers the case, as in the example, and leave out what the fix decided. A regenerated spec may settle the case another way, and the gap is still closed. "… say what the card shows when a contact's name is longer than the card …" is right. "… say that the card cuts a long name at 40 characters and ends it with an ellipsis …" is wrong: it fails a spec that covers the long name and wraps it to a second line.
  - **It stated the wrong behaviour for the case.** A question about the subject gets a yes from it, so name the right behaviour: "Does the spec either say **that** a manager with the setting off still gets messages about committed work, or raise it as an open question?", not "… say **whether** the manager gets them".

  Check a question for a silent spec before you reply: if a spec that covers the case but decides it differently from the fix would get a no, the question is too narrow. Rewrite it.

- **lesson**: one general rule in one line: what a spec of this kind has to state. Write it for a spec of a different feature, because that is where it will be read. Example: "A text built from user data has a criterion for a value longer than its container", not "Contact names must be truncated".

Never name a ticket key (such as ABC-123) in the question or the lesson.

## Reply

```json
{
  "outcome": "business | technical | infrastructure | drop",
  "bug": "<one sentence: what a person saw, in plain words>",
  "reason": "<one sentence: why this outcome>",
  "question": "<for business or technical; otherwise empty>",
  "lesson": "<for business or technical; otherwise empty>"
}
```

## The candidate

{{CARD}}

## The spec documents before the fix

{{SPECS}}

{{RETRY}}
