# UML in Mermaid — cookbook for Dirijen plans

Copy-ready Mermaid for all 14 UML diagram types, plus Before/After, Decision, and ER diagrams. Every block passes official `mermaid.parse()` and renders cleanly in GitHub, VS Code, and `scripts/check-plan.ts`. Replace labels; keep the shape and semantic class conventions.

**Contents:** [Selection matrix](#selection-matrix) · [Shared conventions](#shared-conventions) · [Decision diagram](#decision-diagram) · [Before / after comparison (feature plans)](#before--after-comparison-feature-plans) · [Behavioral diagrams (7 UML types)](#behavioral-diagrams-7-uml-types) · [Structural diagrams (7 UML types)](#structural-diagrams-7-uml-types) · [Data diagram (non-UML)](#data-diagram-non-uml)

## Selection matrix

All 14 UML types ([GeeksforGeeks UML introduction](https://www.geeksforgeeks.org/system-design/unified-modeling-language-uml-introduction/), [OMG UML 2.5.1](https://www.omg.org/spec/UML/2.5.1/About-UML)), plus ER. A `large` plan draws every type whose trigger matches; smaller plans draw only what the reader needs, plus these:

| Plan | Always draw |
|---|---|
| `feature`, `medium` or `large` | Before / after structure |
| `bugfix`, `medium` or `large` | Cause chain |
| `ui` | none; wireframes replace the structure diagram |
| any plan with a decision | one decision diagram per `DEC-NN` |
| any plan with 4+ tasks or parallel waves | activity diagram of the execution waves |

| Family | Diagram | Mermaid type | Draw it when the plan… | When required |
|---|---|---|---|---|
| Behavioral | **Activity** | `flowchart TD` | has execution waves, a multi-step algorithm, or branching logic | 4+ tasks or parallel waves |
| Behavioral | **Use case** | `flowchart LR` | adds or changes what a user, agent, or plugin can do | When user-visible capability changes |
| Behavioral | **Sequence** | `sequenceDiagram` | adds or changes a request flow, hook pipeline, protocol message, or async turn | When ≥ 2 components exchange messages |
| Behavioral | **State machine** | `stateDiagram-v2` | touches an FSM, lifecycle, lease, queue, or anything with a `formal/*.tla.ts` model | When state transitions change |
| Behavioral | **Communication** | `flowchart LR` | needs to show *who links to whom* with numbered message order more than timing | Instead of sequence for wide, shallow fan-out |
| Behavioral | **Timing** | `gantt` | depends on timeouts, debounce, polling intervals, TTLs, or ordering windows | When a duration or deadline is part of correctness |
| Behavioral | **Interaction overview** | `flowchart TD` | strings several sequence diagrams together behind decisions | When ≥ 3 sequence diagrams exist |
| Structural | **Class** | `classDiagram` | adds or changes interfaces, ports, adapters, `Spec` + `Registry` types | When a type contract changes |
| Structural | **Object** | `classDiagram` | needs a concrete example instance (fixture, config, wire payload) | When an example clarifies a class diagram |
| Structural | **Component** | `flowchart LR` | changes package boundaries, ports/adapters wiring, or plugin slots | When dependencies between modules change |
| Structural | **Composite structure** | `flowchart LR` | changes the internal parts/ports of one component (e.g. a server's hook pipeline) | When internals of a single unit are rewired |
| Structural | **Package** | `flowchart TD` | moves files between packages or changes `@dirijen/*` import direction | When layering or workspace dependencies change |
| Structural | **Deployment** | `flowchart LR` | changes processes, runtimes, ports, files on disk, or CLI/server/browser topology | When runtime topology changes |
| Structural | **Profile** | `classDiagram` | introduces new stereotypes/vocabulary (plugin manifest kinds, new `Spec` families) | Rare; only for new extension vocabulary |
| Data (non-UML) | **ER** | `erDiagram` | changes a SQLite schema, migration, or persisted record shape | When persisted data shape changes |

## Shared conventions

| Concept | Mermaid construct | Why (Moody / C4) |
|---|---|---|
| Component / module / task | `id["Name<br/>(role or tech)"]` | Dual coding: name + role |
| Decision / branch | `id{"Question?"}` | Semiotic clarity |
| Use case / start / end | `id(["Label"])` or `(( ))` | Visual distinction from tasks |
| Database / persistent store | `id[("SQLite<br/>state.sqlite")]` | Semantic transparency |
| Diagram cross-reference | `id[["ref DG-04<br/>Title"]]` | Cognitive integration |
| Dependency / optional flow | `A -. "«import»" .-> B` | Dashed = weaker coupling |
| Stereotype | `«interface»`, `«component»`, `«port»` | UML 2.5.1 notation |

Reusable semantic `classDef` palette (light fill + dark text + distinct border style so it remains legible in both light and dark Markdown viewers and for colorblind readers):

```mermaid
flowchart LR
    classDef chosen fill:#e8f5e9,stroke:#2e7d32,stroke-width:3px,color:#1b5e20,font-weight:bold
    classDef recommended fill:#e3f2fd,stroke:#1565c0,stroke-width:2px,color:#0d47a1
    classDef rejected fill:#f5f5f5,stroke:#757575,stroke-dasharray:5 5,color:#616161
    classDef superseded fill:#fff8e1,stroke:#8d6e63,stroke-dasharray:3 3,color:#5d4037
    classDef added fill:#e8f5e9,stroke:#2e7d32,stroke-width:2px,color:#1b5e20
    classDef changed fill:#fff3e0,stroke:#ef6c00,stroke-width:2px,color:#e65100
    classDef removed fill:#ffebee,stroke:#c62828,stroke-dasharray:5 5,color:#b71c1c

    c["chosen / added"]:::chosen
    r["recommended"]:::recommended
    ch["changed"]:::changed
    x["rejected"]:::rejected
    s["superseded"]:::superseded
    rm["removed"]:::removed
```

## Decision diagram

Required for every `DEC-NN`. Open decision: one `recommended` option. Settled: one `chosen`, others `rejected`. Changed: old choice becomes `superseded`.

```mermaid
flowchart LR
    classDef chosen fill:#e8f5e9,stroke:#2e7d32,stroke-width:3px,color:#1b5e20,font-weight:bold
    classDef rejected fill:#f5f5f5,stroke:#757575,stroke-dasharray:5 5,color:#616161
    classDef superseded fill:#fff8e1,stroke:#8d6e63,stroke-dasharray:3 3,color:#5d4037

    DEC01{"DEC-01<br/>Where do tags persist?"}
    optA["A. New SQLite table<br/>[Chosen]"]:::chosen
    optB["B. JSON column on sessions<br/>[Superseded v2]"]:::superseded
    optC["C. Client localStorage<br/>[Rejected]"]:::rejected

    DEC01 -->|"queryable; needs migration"| optA
    DEC01 -->|"no migration; slow filter"| optB
    DEC01 -->|"not shared across devices"| optC
```

Pair with one Decision log row: `| DEC-01 | Accepted | A | Queryable filter beats migration cost | v2 |`.

## Before / after comparison (feature plans)

Use two peer `subgraph` blocks inside one `flowchart LR` so reviewers compare old vs new in a single glance.

```mermaid
flowchart LR
    classDef added fill:#e8f5e9,stroke:#2e7d32,stroke-width:2px,color:#1b5e20
    classDef removed fill:#ffebee,stroke:#c62828,stroke-dasharray:5 5,color:#b71c1c

    subgraph Before["Before (client-only)"]
        bClient["Web client"] -->|"reads/writes"| bLocal[("localStorage<br/>[Removed]")]:::removed
    end

    subgraph After["After (server-persisted)"]
        aClient["Web client"] -->|"POST /sessions/:id/tags"| aApi["Server route<br/>[Added]"]:::added
        aApi -->|"SQL via StateStore"| aDb[("SQLite<br/>session_tags [Added]")]:::added
    end
```

## Behavioral diagrams (7 UML types)

### 1. Activity — execution waves (4+ tasks or parallel waves)

Every `T-NN` from the Tasks table appears as a node.

```mermaid
flowchart TD
    startNode(("Start"))
    T01["T-01<br/>Add StateStore tag port"]
    T02["T-02<br/>Implement SQLite adapter"]
    T03["T-03<br/>Implement memory adapter"]
    T04["T-04<br/>Wire server routes + tests"]
    gate{"bun run verify<br/>green?"}
    doneNode((("Done")))

    startNode --> T01
    T01 --> T02
    T01 --> T03
    T02 --> T04
    T03 --> T04
    T04 --> gate
    gate -->|"yes"| doneNode
    gate -->|"no: fix root cause"| T01
```

### 2. Use case

Actors sit outside the system boundary; use cases are stadiums; `«include»` and `«extend»` use dashed arrows.

```mermaid
flowchart LR
    operator(["Actor: Operator"])
    plugin(["Actor: Plugin"])

    subgraph DirijenWeb["System: Dirijen Web"]
        ucTag(["Tag a session"])
        ucFilter(["Filter sessions by tag"])
        ucSource(["Contribute tag source"])
        ucFilter -. "«include»" .-> ucTag
    end

    operator --> ucTag
    operator --> ucFilter
    plugin --> ucSource
```

### 3. Sequence

Use `autonumber`, explicit `actor` / `participant` roles, activations (`+`/`-`), and `alt`/`else`/`opt`/`loop` blocks.

```mermaid
sequenceDiagram
    autonumber
    actor Operator
    participant UI as Web client
    participant API as Server route
    participant Hooks as ServerHookPipeline
    participant DB as StateStore (SQLite)

    Operator->>UI: Add tag "review"
    UI->>+API: POST /sessions/:id/tags
    API->>Hooks: run("tag.beforeAdd")
    Hooks-->>API: allow
    alt tag already exists
        API-->>UI: 409 Conflict
    else new tag
        API->>DB: insertTag(sessionId, name)
        DB-->>API: ok
        API-->>-UI: 201 Created
    end
    Note over DB: Writes are serialized per session
```

### 4. State machine

```mermaid
stateDiagram-v2
    [*] --> Idle
    Idle --> Running : turn.start
    Running --> AwaitingApproval : tool.requiresApproval
    AwaitingApproval --> Running : approve
    AwaitingApproval --> Idle : deny / cancel
    Running --> Idle : turn.end
    Idle --> [*] : session.close
```

### 5. Communication

Same messages as a sequence, drawn as structural links with numbered order — clearer than sequence for wide fan-out.

```mermaid
flowchart LR
    router["Router"]
    reg["PreviewRegistry"]
    md["MarkdownAdapter"]
    img["ImageAdapter"]

    router -->|"1: resolve(file)"| reg
    reg -->|"2a: canPreview(file)"| md
    reg -->|"2b: canPreview(file)"| img
    md -->|"3: render()"| reg
```

### 6. Timing

Use `gantt` with relative seconds (`dateFormat s`, `axisFormat %Ss`) or milliseconds (`dateFormat x`, `axisFormat %S.%Ls`) to show lifelines, debounce windows, timeouts, and TTLs.

```mermaid
gantt
    title Autosave debounce and TTL timeline
    dateFormat s
    axisFormat %Ss

    section Input lifeline
        User typing          :active, in1, 0, 2s
        Input idle           :in2, after in1, 8s

    section Autosave lifeline
        Waiting for idle     :sv1, 0, 4s
        Debounce fires (2s)  :crit, sv2, after sv1, 1s
        Cached (TTL 5s)      :done, sv3, after sv2, 5s
```

### 7. Interaction overview

An activity flow whose nodes reference sequence diagrams (`DG-NN`) by ID.

```mermaid
flowchart TD
    startNode(("Start"))
    refAuth[["ref DG-04<br/>Authenticate request"]]
    needsApproval{"Tool requires<br/>approval?"}
    refApprove[["ref DG-05<br/>Approval round-trip"]]
    refRun[["ref DG-06<br/>Execute tool"]]
    doneNode((("Done")))

    startNode --> refAuth --> needsApproval
    needsApproval -->|"yes"| refApprove --> refRun
    needsApproval -->|"no"| refRun
    refRun --> doneNode
```

## Structural diagrams (7 UML types)

### 8. Class — ports, adapters, registries

```mermaid
classDiagram
    direction BT
    class KeyValueStorage {
        <<interface>>
        +get(key: string) Promise~string | null~
        +set(key: string, value: string) Promise~void~
    }
    class SqliteStorage {
        -db: Database
        +get(key: string) Promise~string | null~
        +set(key: string, value: string) Promise~void~
    }
    class MemoryStorage {
        -map: Map~string, string~
        +get(key: string) Promise~string | null~
        +set(key: string, value: string) Promise~void~
    }
    SqliteStorage ..|> KeyValueStorage : implements
    MemoryStorage ..|> KeyValueStorage : implements
```

### 9. Object — concrete instance

```mermaid
classDiagram
    direction LR
    class t1["t1 : SessionTag"] {
        id = "tag_01"
        name = "review"
        sessionId = "s_42"
    }
    class s42["s_42 : Session"] {
        id = "s_42"
        status = "idle"
    }
    t1 --> s42 : belongsTo
```

### 10. Component

```mermaid
flowchart LR
    subgraph Web["«component» @dirijen/web"]
        client["Client UI"]
        server["Server routes"]
    end
    sdk["«component»<br/>@dirijen/web-sdk"]
    port(("«port»<br/>StateStore"))
    runtime["«component»<br/>@dirijen/runtime"]

    client -->|"uses Slot / defineSurface"| sdk
    server -->|"requires"| port
    runtime -. "provides" .-> port
```

### 11. Composite structure

```mermaid
flowchart LR
    subgraph WebServer["WebServer (internals)"]
        inPort(["«port» HTTP"])
        router["router : Router"]
        hooks["hooks : ServerHookPipeline"]
        store["store : StateStore"]
        outPort(["«port» SSE events"])

        inPort --> router --> hooks --> store
        hooks --> outPort
    end
```

### 12. Package

```mermaid
flowchart TD
    web["«package»<br/>@dirijen/web"]
    sdk["«package»<br/>@dirijen/web-sdk"]
    runtime["«package»<br/>@dirijen/runtime"]
    protocol["«package»<br/>@dirijen/protocol"]

    web -. "«import»" .-> sdk
    web -. "«import»" .-> runtime
    sdk -. "«import»" .-> protocol
    runtime -. "«import»" .-> protocol
```

### 13. Deployment

```mermaid
flowchart LR
    subgraph Host["«device» Developer machine"]
        cli["dirijen CLI<br/>(Bun process)"]
        server["Web server<br/>(Bun.serve :PORT)"]
        db[("SQLite<br/>.dirijen/state.sqlite")]

        cli -->|"spawns"| server
        server -->|"bun:sqlite"| db
    end

    subgraph Client["«device» Browser"]
        app["Web client bundle"]
    end

    app -->|"HTTP + SSE"| server
```

### 14. Profile

Use only when a plan introduces new plugin/extension vocabulary.

```mermaid
classDiagram
    direction BT
    class Spec {
        <<metaclass>>
    }
    class Previewer {
        <<stereotype>>
    }
    class ToolExtractor {
        <<stereotype>>
    }
    Previewer --|> Spec : extends
    ToolExtractor --|> Spec : extends
```

## Data diagram (non-UML)

### 15. ER — SQLite schema

```mermaid
erDiagram
    SESSIONS ||--o{ SESSION_TAGS : "has"
    SESSIONS {
        text id PK
        text status
    }
    SESSION_TAGS {
        text id PK
        text session_id FK
        text name UK
    }
```
