```mermaid
stateDiagram-v2
  [*] --> Idle
  Idle --> Running : start
  Running --> Idle : stop
  Running --> [*]
  state "Waiting for input" as W
  Running --> W
  state pick <<choice>>
  W --> pick
```

```mermaid
stateDiagram
 direction LR
 a --> b
 note right of a
  hidden
 end note
 b : A described state
```
