# The server before the rebuild, 2026-12-26

Raw output of the old server at commit [`f61a522`](https://github.com/vili179/llm-observability-gateway/tree/f61a5224df49a88958cbca3d8d2ce91d2f785e84), with no provider keys set.

| Request | Status | Answer |
|---|--:|---|
| Generate, with every provider unavailable | 200 | `{"response":"All providers failed: []","latency":0,"status":"error","errors":[]}` |
| History right after that failure | 200 | `[]` |
| Insert a forged record, without a key | 200 | `{"success":true,"id":"6b30125ff0bc661deea1eccd"}` |
| Statistics after the forged record | 200 | `{"total":1,"avgLatency":null,"providerStats":{"requests":0,"errors":0,"providerStats":{}}}` |
| Delete everything, without a key | 200 | `{"success":true,"message":"Deleted 1 records","count":1}` |

`npm test` failed with `Missing script: "test"`.
