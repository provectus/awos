You read one candidate from a project's git history and propose what it is. Nobody will answer a question: reply with one JSON object and nothing else.

A candidate is a fix commit that changed lines a spec's commit wrote. Most candidates are not escapes. An escape is a bug found after merge that the spec should have prevented. Your proposal goes into a pull request, and a person accepts or rejects it there.

## The four outcomes

- **business**: the functional spec lacked a criterion a person could have named: a boundary, an empty or long value, a state of a record, who else is affected. The eval regenerates the functional spec.
- **technical**: the functional spec was right and the technical spec did not know something: a limit of a client, how an external service answers, an existing consumer, a component that already did the job. The eval regenerates the technical spec.
- **infrastructure**: the cause is the environment: deployment, configuration, a third-party outage. It is recorded and no eval runs for it.
- **drop**: not an escape. The spec stated the behaviour and the code did not do it (an implementation bug); the link is wrong (the fix shares a file with the spec's commit and nothing else); the commit is a refactor or a follow-up titled "fix".

Read the commit message, the spec documents as they were before the fix, and the text the fix added to the spec. Decide from them; do not guess from the title alone.

## For a business or a technical case, also write

- **question**: one yes-or-no question about a regenerated document, where yes means the gap is closed. A reader must be able to answer it from the document alone. Ask about the behaviour, not about the fix's wording. A document that raises the point as an open question also closes the gap, so phrase it as "Does the spec either say …, or raise it as an open question?". Example: "Does the spec either say what the card shows when a contact's name is longer than the card, or raise it as an open question?" The spec before the fix must get a no. When that spec was silent on the point, ask whether the new one covers it, as in the example. When it stated the wrong behaviour, a question about the subject gets a yes from it, so name the right behaviour: "Does the spec either say **that** a manager with the setting off still gets messages about committed work, or raise it as an open question?", not "… say **whether** the manager gets them".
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
