# Baseline, 2026-12-26

Raw output of the old server at commit [`f61a522`](https://github.com/vili179/llm-observability-gateway/tree/f61a5224df49a88958cbca3d8d2ce91d2f785e84), with no provider keys set.

1. Generate, every provider unavailable: {"response":"All providers failed: []","latency":0,"status":"error","errors":[]} HTTP 200
2. History right after that failure: [] HTTP 200
3. Insert a forged record without a key: {"success":true,"id":"6b30125ff0bc661deea1eccd"} HTTP 200
4. Stats after the forged record: {"total":1,"avgLatency":null,"providerStats":{"requests":0,"errors":0,"providerStats":{}}} HTTP 200
5. Delete everything without a key: {"success":true,"message":"Deleted 1 records","count":1} HTTP 200
6. npm test: npm error Missing script: "test" npm error npm error To see a list of scripts, run: npm error   npm run 
