# Dependencies

A dependency is anything the project needs in order to work that the checkout does not contain: a database, a queue, a cache, a search index, object storage, another service of the same organisation, a third-party API, a model provider. The instance is only as complete as its dependencies, so each one is found, given the fullest form this machine allows, and proven.

Read this file when the project needs more than one data store it already starts by itself.

## Finding them

The project's configuration is the evidence. It says what the project talks to and, more usefully, how it is told where each thing is. Look in this order; a later source fills gaps in an earlier one and does not overrule it.

1. **The settings code.** The class or module where the application declares the variables and config keys it reads, with their defaults. It is usually the most complete list.
2. **Committed samples.** `.env.example`, sample config files, a documented list of variables.
3. **Infrastructure and deployment files.** Terraform, CloudFormation or CDK, Kubernetes manifests and Helm values, compose files, CI workflows. They show which variable is wired to which resource, and which resources exist per environment.
4. **Client code.** SDK imports, base URLs, the modules that wrap a remote service. They show which operations the project actually calls.
5. **The tests.** Whatever they mock or fake is a dependency, and the fixtures show the shape of its answers.
6. **The developer's own environment file.** A git-ignored `.env` shows where this person's setup points, which is often the non-production instance being looked for. It also holds live secrets, so read it narrowly: every variable's name, and the value only of a variable that is an address — a URL, host, endpoint, port or region. From a URL keep the host and port and drop any user and password. Never print, copy or record the value of a token, key, password or connection string. What it shows is a lead about one machine; nothing from it is written into a committed file.

On a project with many dependencies, hand this search to a subagent (`Explore`), giving it this file's path and asking for the table below. The files are many and only the table is needed here.

The result is one row per dependency:

| Dependency | What it is                          | Told by                              | Evidence                         | Non-production instance        |
| ---------- | ----------------------------------- | ------------------------------------ | -------------------------------- | ------------------------------ |
| orders-db  | PostgreSQL 17                       | `DATABASE_URL`                       | settings module; compose file    | — (started locally)            |
| search     | OpenSearch                          | `SEARCH_ENDPOINT`                    | Terraform module; client wrapper | dev domain, private network    |
| billing    | third-party HTTP API, paid per call | `BILLING_API_URL`, `BILLING_API_KEY` | client module; test fixtures     | vendor sandbox, per the README |

`Told by` matters most. The variable or config key that tells the application where a dependency is, is what the script sets to point the application at whatever form the dependency takes in the instance. A dependency whose location is fixed in code cannot be redirected: record it under `## Limits`.

## The form each one takes

Take the first form that can be made to work. The order is by how much of the project it leaves working and how independent it keeps the instance.

The user decides one thing: which real services the instance may use. Each service is decided separately, though one `AskUserQuestion` may list several as a multi-select — "Which of these should the instance reach for real?" — each option naming the service, the environment found for it, and what the instance could read or change there. A service the user does not choose is not thereby unreachable: it is stubbed when a stub can be made, and it goes under `## Limits` only when one cannot. The exception is a service that costs money, which has a question of its own; see below.

### 1. `local` — run it for this instance

The dependency runs on this machine as part of the instance: the same engine in a container (PostgreSQL, Redis, Neo4j, OpenSearch, Kafka), or an emulator of a managed service (object storage, a key-value store, a queue, a secrets store). It carries the instance name and its own port, starts in `up`, stops in `down`, and its contents are part of the known state: created and seeded when the snapshot is built, restored by `reset`.

This is the form for everything the project writes to — its own databases, tables, indexes, buckets, queues. A store that two worktrees share cannot be reset by either without breaking the other, so the project's own data is never taken from a shared environment, however reachable that environment is.

Record an emulator as an emulator, with what it is known not to reproduce.

### 2. `remote` — reach a real non-production instance

For a service that cannot be run here: another team's service, a managed service with no emulator, a third party's sandbox. The instance talks to one that already runs somewhere.

- **Finding one.** The table's last column, from configuration. When the project runs on a cloud provider, that provider's CLI can show what is deployed and where; see "Looking in AWS" below. For a third party, its documented sandbox or test mode.
- **Choosing one.** Never pick an environment yourself. A name or a tag does not reliably tell a development environment from production. Put what you found to the user with `AskUserQuestion` — the candidates, each with its evidence — and use only what they choose. A service with no candidate chosen takes the next form.
- **Credentials.** The script passes the application exactly the variables this dependency needs, named in the record's `Requires` line, from the developer's environment. When the application fetches them from a secret store instead, see "When credentials come from a secret store" below. Nothing else comes with them.
- **Reaching it.** A public endpoint needs only its address. One on a private network needs a tunnel — a port forward through the provider's session service, an SSH forward through a bastion — and the tunnel belongs to the instance: `up` opens it on a free local port of its own and points the application at that port, the process is recorded as the instance's, and `down` and the orphan sweep close it. Two worktrees get two tunnels on two ports.
- **Sharing.** The service behind it is one service, whatever the number of tunnels. What one instance writes there, every other instance sees, and `reset` does not undo it. Say so in the record with `Shared: yes`, and say which operations the project performs on it. Prefer read-only credentials where the service offers them.

### 3. `stub` — stand in for it

A stub answers in place of the real service. It makes the project's side of the conversation observable and nothing else, so it comes after the real thing: for a service that cannot be reached from this machine, one the user did not choose to use for real, or one that costs money and the user chose not to spend it.

A stub can be made when two things hold: the application can be told where the service is, through its `Told by` variable or secret, and there is evidence of what the service answers. Without the first there is nowhere to put it; without the second its answers would be invented.

What the stub answers comes from evidence of the contract, in this order: a published specification of the API; the project's client code, which shows the calls made and the fields read; fixtures and recorded responses in the tests; and, when the real service is reachable once, its actual responses to those calls. Do not invent an answer the evidence does not support: leave that operation out, and the stub will refuse it.

A stub is honest when:

- it runs as part of the instance, on its own port, started by `up` and stopped by `down`, with the application pointed at it through the `Told by` variable;
- it refuses a request it has no answer for, with an error that names the request, so a gap in the contract shows as a failure and not as an empty success;
- it keeps a log of the requests it received, and the description says where, so a check can confirm that the application called it and with what;
- its answers are the same every time, so a check that passed once passes again;
- the record carries a `Limit` line saying what cannot be observed through it.

Use what the project already has before writing anything: a mock server among its dev dependencies, the fakes its tests use if they can listen on a port, the vendor's own local emulator. Otherwise write the smallest server that does the above in a language the instance's runtime already provides, under `context/interaction/`.

A project with many third-party services needs many stubs. Write the server once and give it one file of answers per service — the operations the project calls, each with its fixed answer — so a new service adds data and no code. Working out one service's operations and answers from its client code and fixtures is independent of the others: hand each to a subagent with this section and the service's name, and take back its answers file. Stub the operations the project calls and no others; a service used for one call gets a stub with one answer.

A model provider is the common paid case. A stub that returns a fixed completion proves nothing about the quality of an answer, but it lets everything around the call be observed: the request is made, the reply is stored and shown, the failure path works.

When the real service is reachable too, check the stub against it once during the proof: send the stub's own requests to the real service and compare the shape of the answers — status, fields, types — not their values. A difference is a stub to correct.

### 4. Unreachable

When none of the above works, the dependency goes under `## Limits` with the reason no form worked — its address is fixed in code, nothing shows what it answers — and what was tried, and the surfaces that need it say so in their `Use for` line. This is the last resort, not a default: a part of the project that does not work in the instance is a part no check can cover.

## When credentials come from a secret store

Some applications do not read a dependency's address and credentials from the environment: they fetch a secret by name at runtime. The instance then has a secret store of its own, run `local`, which starts empty and which only the script writes to. The instance is never pointed at the real store, which would hand it every secret there, the real database's included.

The names come from the code, not from the real store. The application is what asks for a secret, so the code states the name it requests and the fields it reads from the answer, and that is what the instance's store has to serve. Record both in the dependency's `Told by` line — "the `uri` field of the secret `<name>`". A name built from a variable, such as an environment prefix, is settled by the value the script gives that variable.

`up` fills the store in two steps, in this order, before any dependency is migrated or seeded and before the application starts:

1. **Live.** For each `remote` dependency, copy from the real store the secrets its `Told by` line names. These are the only secrets ever read from the real store; the secrets of a `local` or `stub` dependency are never copied.
2. **Not live.** For each `local` and `stub` dependency, write a generated secret under the name the code requests, with the fields the code reads: the instance's own address, credentials the script made up. This step comes last on purpose. It overwrites whatever is there, so a real value that reached the store by mistake does not survive it.

Where one secret carries the values of several dependencies, both steps work on its fields, not on the whole secret: the second replaces the fields of the dependencies that are not live and leaves a live one's fields alone.

A secret on neither list is not in the store. An application that asks for it gets "not found", which reaches nothing live and shows as a failure.

The same order holds for values the application reads from the environment: the variables `Requires` names are taken first, and the script sets the generated ones last.

## Services that cost money

A service billed per call — a model provider, a paid data API, a messaging provider — is the user's decision, one service at a time. Ask with `AskUserQuestion`, one question per service: "[service] is billed per call. Should the instance use the real one?" with **Use the real one** (the instance will spend money whenever a check exercises it), **Stub it** (what the stub can and cannot show), and **Leave it unreachable**. Name what the project uses the service for, so the user knows what each answer makes observable.

Unattended, a paid service is stubbed, and the report says the real one was not asked about.

## Looking in AWS

When the configuration shows the project runs on AWS — infrastructure code with the AWS provider, the AWS SDK among its dependencies, an infrastructure record in `context/sources/sources.md` — the AWS CLI can find a non-production instance of something the project depends on and show how to reach it.

- Use the account, region and profile the configuration or the sources record names. When the CLI is not logged in, say so with the login command and go on without this search.
- Listing and describing calls only. Nothing is created, changed or deleted, and no secret's value is read; a parameter's or a secret's name is enough to know it exists.
- Start from the name the project's configuration uses for the dependency and from environment tags. Useful places: the tagging API for resources by tag, API gateways, load balancers, container services, function URLs, stack outputs, DNS records.
- For each candidate find out what the instance needs to know: its address; whether that address is public or inside a private network; how a caller authenticates; and, for a private one, what route exists from this machine — a session-manager port forward through an instance in that network, a bastion, a VPN the user is on.
- Hand this to a subagent (`Explore`) when the account is large, with this section and the dependency's name, and take back only the candidates.

What comes back are candidates for the user to choose from, as under "Choosing one". The project's own data stores in that account are not candidates: they are run locally.

## Proving them

Each `## Depends on:` record has a `Verify` line, proven like a surface's:

- `local`: a request from the application that reads or writes it succeeds, and what it holds is part of the fingerprint `reset` restores.
- `remote`: a request from the application through the instance's own address for it — the tunnel's local port when there is one — returns a real answer. After `down`, the tunnel's port is closed and its process is gone.
- `stub`: an operation the stub knows returns its answer, a request it does not know is refused, and both appear in its request log.

When the instance has a secret store of its own, the proof has a step for it, run after the others have exercised the application and before `down`:

- Listing the store shows only names from the two lists, and each secret of a `local` or `stub` dependency carries the generated value.
- The store's request log shows which secrets the application asked for. Every name it asked for is on one of the two lists. A name on neither is a dependency the search missed: find what it belongs to and give it a form.

In the collision check, every port the instance owns moves when it is held — the application's, each local dependency's, each stub's, each tunnel's.
