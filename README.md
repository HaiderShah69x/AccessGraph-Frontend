# AccessGraph

AccessGraph is a high-performance, client-side Cloud Infrastructure Entitlement Management (CIEM) and identity attack path analysis engine. Built entirely with React, TypeScript, and WebGL, the platform ingests massive multi-cloud infrastructure telemetry payloads—including AWS IAM, Azure RBAC, and Kubernetes cluster resource specifications—processing and rendering complex relationship graphs deterministically inside the local browser runtime environment.

---

## 🛠️ System Architecture & Engineering Blueprint

To achieve high performance on standard consumer hardware (e.g., integrated Intel UHD architecture) without introducing heavy server-side dependency costs, AccessGraph implements a decoupled, multi-threaded worker pipeline:

[Telemetry Payload] ──> [Streaming SAX Tokenizer Worker] ──> [Compressed Sparse Row Arrays]
│
▼
[60 FPS Viewport Graph] <── [Adaptive 3D Layout Simulation Engine] 💾 [V8 Slab Memory Protection]


### 1. Ingestion Pipeline: Deep Entity Extraction & SAX Tokenizer
* **Multi-Cloud Router:** Rather than utilizing standard `JSON.parse()`, which triggers massive heap allocations and causes UI freeze frames on multi-megabyte payloads, AccessGraph processes incoming JSON as a fast, stateful tokenized stream.
* **14-Alias Ingestion Routing:** Features a native routing layout mapping deep nested arrays down to discrete elements:
  * **AWS Matrix Keys:** `userMatrix`, `roleMatrix`, `groupMatrix`, `iamUsers`, `iamRoles`, `iamGroups`, `iamPolicies`
  * **Azure RBAC Keys:** `resourceGroups`, `principals`, `roleAssignments`, `subscriptions`
  * **Kubernetes Core Keys:** `serviceAccounts`, `clusterRoles`, `pods`, `resources`, `items`, `subjects`
* **Granular Extraction:** The SAX tokenizer detects nested array pathways and flips into `EXTRACT_OBJECT` boundaries right at the individual structural element brackets (`{...}`). This emits lightweight `ParsedEntity` records into an optimized, recycling chunk buffer loop instead of aggregating massive parent string structures into the V8 old-generation memory space.

### 2. Multi-Cloud Normalization & Cross-Domain Adjacency
* **Kubernetes Identifier Normalization:** Standardizes disjointed identity fields (`uid`, `serviceAccountName`, `spec.serviceAccountName`) and assigns consistent composite keys utilizing a deterministic structural template:
  $$\text{stableId} = \text{k8s-}\{\text{namespace}\}\text{-}\{\text{name}\}$$
* **Federated Trust Extractor (OIDC/IRSA/Workload Identity):** Scans across provider scopes by inspecting STS configurations like `AssumeRolePolicyDocument` and `assumeRolePolicyDocument`. It isolates `Federated` principal target pointers and translates them directly into directional assume-role edges, building explicit security bridges across AWS, Azure, and Kubernetes.

### 3. V8 Slab Memory Protection Layer
* **Memory Limits:** To comfortably ingest dense telemetry footprints within V8 heap boundaries, the processing thread utilizes a fixed **4MB `PageSegmentedArray` slab allocation pattern**.
* **Zero Deoptimization:** By keeping entity arrays tightly sized and avoiding large dynamic push cycles, the browser engine avoids garbage-collection thrashing and prevents hidden dynamic array deoptimizations.

### 4. Physics Engine & Adaptive 3D Graph Layout (`GraphCanvas.tsx`)
The visualization panel uses `3d-force-graph` driven by a customized 3D spatial simulation matrix powered by `d3-force-3d`:

* **Multi-Axis Charge Force:** Implements a dynamic many-body repulsion baseline with a targeted distance limit (`.distanceMax(600)`) to maintain expanding multi-dimensional visibility without running into orbital pixel drift.
* **Density-Adaptive Charge Matrix:** Automatically calculates edge and vertex saturation limits to shift physics charge steps dynamically:
  * **Sparse Density (< 100 edges):** $-120$ strength vector
  * **Moderate Density (100–500 edges):** $-80$ strength vector
  * **Dense Infrastructure (> 500 edges):** $-40$ strength vector
* **Zero-Edge Friction Fallback:** To solve middle-canvas centroid collapse when processing completely isolated or unlinked identity datasets (`edgeCount === 0`), the engine injects a custom spatial repulsion modifier:
  $$\text{repulsion strength} = -20 \times \text{nodeCount}$$
  Combined with a structural boundary guard (`d3.forceCollide(25)`), this forces disconnected infrastructure clusters into clean, radial distributions around the coordinate origin, maintaining a comfortable padding buffer and eliminating label overlapping or Z-fighting artifacts.
* **Hardware-Aware Centering:** Employs low-gravity viewport tracking via `.forceCenter(0, 0, 0).strength(0.08)` to stabilize massive clusters smoothly, maximizing frame rate pacing on integrated graphics systems.

---

## 🏗️ Local Installation & Development Running

### Prerequisites
* Node.js (v18 or higher recommended)
* npm or yarn

### 1. Initialize Project Environment
Clone this private repository into your local space and run the installation script:
```bash
npm install
2. Launch Local Fast-Refresh Development Server
Spin up the local Vite-powered bundler framework runtime:

Bash
npm run dev
Open your web browser and navigate to http://localhost:5173.

3. Source Quality & Compilation Tests
Execute the TypeScript type check engine to scan your files for static compiler errors:

Bash
npx tsc --noEmit
🔒 Confidentiality & Security
Proprietary Software Asset — All Rights Reserved.
This repository is configured explicitly as a Private Repository. Unauthorized duplication, distribution, reverse engineering, or hosting of this application code structure across public or unencrypted networks is strictly prohibited.
