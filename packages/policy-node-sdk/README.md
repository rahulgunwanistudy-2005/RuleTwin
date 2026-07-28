# RuleTwin Policy Node SDK

A dependency-free contract and test harness for deterministic, typed RuleTwin policy nodes.

## Node requirements

Every node declares typed input/output ports, a configuration schema, deterministic `evaluate` behavior, a human-readable `explain` function, and at least two test vectors. Arbitrary code execution, network access, and filesystem access are outside the hosted-node contract.

```js
import { countryRegionCoverageNode, runTestVectors } from './index.js';

const report = runTestVectors(countryRegionCoverageNode);
if (!report.passed) throw new Error('Node vectors failed.');
```

Run `npm run test:sdk` from the repository root.
