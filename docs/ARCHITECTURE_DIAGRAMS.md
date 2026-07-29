# RuleTwin — Architecture & Project Diagrams

---

## 1. System Architecture Overview

```mermaid
flowchart TB
    subgraph Browser["🌐 Browser (Frontend)"]
        UI["index.html\n(React-free SPA)"]
        CSS["styles.css\n(Deep Red + Beige)"]
        APP["app.js\n(Three.js + API client)"]
        CFG["config.js\n(apiBase, env)"]
        UI --> APP
        CSS --> UI
        CFG --> APP
    end

    subgraph Node["⚙️ Node.js Server (src/server.js)"]
        HTTP["HTTP Server\n(Node http module)"]
        WS["WebSocket\n(RealtimeHub)"]
        AUTH["Auth Layer\n(JWT, HMAC)"]
        RATE["RateLimiter"]
        ENGINE["Policy Engine\n(compile + evaluate)"]
        SIM["SimulationService\n(queue + worker)"]
    end

    subgraph Backend["🔌 Backend Contract Layer (src/backend/)"]
        CONTRACT["contract.js\n(Domain Interface)"]
        FACTORY["index.js\n(Factory / Mode Switch)"]
        LOCAL["local-reference-adapter.js\n(SQLite)"]
        SUB0A["sub0-adapter.js\n(Sub0 ABIs)"]
    end

    subgraph Persistence["💾 Persistence"]
        SQLite["SQLite\n(local-reference mode)"]
        SUB0DB["Sub0 Platform\n(sub0 mode)"]
    end

    Browser -->|"HTTP REST / WS"| Node
    HTTP --> AUTH
    AUTH --> ENGINE
    AUTH --> SIM
    HTTP --> Backend
    SIM --> Backend
    Backend --> FACTORY
    FACTORY -->|BACKEND_MODE=local-reference| LOCAL
    FACTORY -->|BACKEND_MODE=sub0| SUB0A
    LOCAL --> SQLite
    SUB0A --> SUB0DB
```

---

## 2. Request Data Flow (Policy Lifecycle)

```mermaid
sequenceDiagram
    actor User as 👤 User (Browser)
    participant App as app.js
    participant Server as server.js
    participant Engine as policy-engine.js
    participant Backend as Backend Contract
    participant DB as SQLite / Sub0

    User->>App: Click "Compile Policy"
    App->>Server: POST /api/compile
    Server->>Engine: compilePolicy(doc)
    Engine-->>Server: findings, hash, valid
    Server-->>App: 200 OK { findings }
    App-->>User: Render findings panel

    User->>App: Click "Run 300-person Simulation"
    App->>Server: POST /api/simulations
    Server->>Backend: createSimulation()
    Backend->>DB: INSERT simulation_run
    Server-->>App: 202 { runId, realtimeToken }
    loop Worker Job Loop
        Server->>Backend: claimJob()
        Backend->>Engine: evaluatePolicy(applicant)
        Engine-->>Backend: decision + trace
        Backend->>DB: insertResult()
    end
    App->>Server: GET /api/simulations/:id (polling / WS)
    Server-->>App: { status: completed, results }
    App-->>User: Render compare view

    User->>App: Click "Publish"
    App->>Server: POST /api/publish
    Server->>Backend: publishPolicy()
    Backend->>DB: SET status=published
    Server-->>App: 200 { endpoint, webhookEndpoint }
    App-->>User: Show production cURL snippets
```

---

## 3. Backend Adapter Pattern

```mermaid
flowchart LR
    subgraph Routes["Route Handlers (server.js)"]
        R1["POST /api/simulations"]
        R2["GET /api/compare"]
        R3["POST /api/publish"]
        R4["GET /api/audit"]
    end

    subgraph Contract["Backend Contract (contract.js)"]
        C1["createSimulation()"]
        C2["getSimulationResults()"]
        C3["publishPolicy()"]
        C4["listAudit()"]
    end

    subgraph Adapters["Adapters"]
        LOCAL["LocalReferenceAdapter\n(SQLite)"]
        SUB0["Sub0Adapter\n(Sub0 ABIs)"]
    end

    R1 --> C1
    R2 --> C2
    R3 --> C3
    R4 --> C4

    C1 --> LOCAL
    C2 --> LOCAL
    C3 --> LOCAL
    C4 --> LOCAL

    C1 -.->|"BACKEND_MODE=sub0"| SUB0
    C2 -.->|"BACKEND_MODE=sub0"| SUB0
    C3 -.->|"BACKEND_MODE=sub0"| SUB0
    C4 -.->|"BACKEND_MODE=sub0"| SUB0
```

---

## 4. Project Directory Structure

```mermaid
flowchart TD
    ROOT["📁 RuleTwin/"]

    ROOT --> PUBLIC["📁 public/\n(Static Frontend)"]
    ROOT --> SRC["📁 src/\n(Node.js Backend)"]
    ROOT --> SUB0["📁 sub0/\n(Platform ABIs & Models)"]
    ROOT --> DOCS["📁 docs/\n(Architecture Docs)"]
    ROOT --> SCRIPTS["📁 scripts/\n(Dev & Admin Tools)"]
    ROOT --> TESTS["📁 tests/\n(Jest Test Suite)"]
    ROOT --> SERVICES["📁 services/\n(Background Worker)"]

    PUBLIC --> HTML["index.html"]
    PUBLIC --> JS["app.js (Three.js + Logic)"]
    PUBLIC --> SCSS["styles.css"]
    PUBLIC --> CFGJS["config.js"]

    SRC --> SRCSRV["server.js (HTTP Routes)"]
    SRC --> SRCENG["policy-engine.js"]
    SRC --> SRCSIM["simulation.js"]
    SRC --> SRCDB["database.js (SQLite)"]
    SRC --> SRCAUTH["auth.js (JWT)"]
    SRC --> SRCWS["websocket.js (WS)"]
    SRC --> BACKEND["📁 backend/"]

    BACKEND --> IDX["index.js (Factory)"]
    BACKEND --> CNTR["contract.js (Interface)"]
    BACKEND --> LREF["local-reference-adapter.js"]
    BACKEND --> S0AD["sub0-adapter.js"]
    BACKEND --> S0CL["sub0-client.js"]
    BACKEND --> S0EM["sub0-emulator.js"]

    SUB0 --> ABI["📁 abi/ (JSON API Specs)"]
    SUB0 --> MODELS["📁 models/ (JSON Schemas)"]
    SUB0 --> POLICIES["📁 policies/"]
    SUB0 --> MIGRATIONS["📁 migrations/"]

    TESTS --> API["api.test.js"]
    TESTS --> PARITY["backend-parity.test.js"]
    TESTS --> DP["sub0-data-plane.test.js"]
```

---

## 5. Frontend Component Map

```mermaid
flowchart LR
    subgraph Hero["🏠 Landing (Hero Section)"]
        H3D["Three.js Geodesic Sphere\n(Interactive 3D)"]
        HCTA["CTA Buttons"]
        JBTN["Run Judge Mode"]
    end

    subgraph Dashboard["📊 Dashboard (5 Tabs)"]
        T01["01 Builder\n(Policy Graph SVG + Inspector)"]
        T02["02 Simulation\n(Progress + Metrics)"]
        T03["03 Compare\n(Country Chart + Traces)"]
        T04["04 Decision API\n(cURL Snippets)"]
        T05["05 Architecture\n(Health + Audit)"]
    end

    subgraph JudgeMode["⚖️ Judge Mode (Overlay)"]
        JC["Three.js Network\n(Cinematic Flythrough)"]
        JT["Animated Text\n(30-Second Story)"]
        JSTATS["Live Stats Counter"]
    end

    Hero --> Dashboard
    JBTN --> JudgeMode
    T01 -->|"Compile"| T02
    T02 -->|"Results"| T03
    T03 -->|"Publish"| T04
    T04 -->|"Evidence"| T05
```
