# Baseline, 2026-12-26

Raw output of the old server at tag baseline-2026-12, with no provider keys set.

1. Generate, every provider unavailable: {"response":"All providers failed: []","latency":0,"status":"error","errors":[]} HTTP 200
2. History right after that failure: [] HTTP 200
3. Insert a forged record without a key: {"success":true,"id":"6b30125ff0bc661deea1eccd"} HTTP 200
4. Stats after the forged record: {"total":1,"avgLatency":null,"providerStats":{"requests":0,"errors":0,"providerStats":{}}} HTTP 200
5. Delete everything without a key: {"success":true,"message":"Deleted 1 records","count":1} HTTP 200
6. npm test: npm error Missing script: "test" npm error npm error To see a list of scripts, run: npm error   npm run 
