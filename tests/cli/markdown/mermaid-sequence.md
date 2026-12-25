```mermaid
sequenceDiagram
  participant A as Alice
  actor B as Bob
  A->>B: Hello Bob, how are you?
  B-->>A: Fine
  A->>A: think
  Note over A,B: A note over both
  Note right of B: aside
  loop every minute
    B-xA: ping
  end
  alt good
    A-)C: async
  else bad
    C-->>A: no
  end
```

```mermaid
sequenceDiagram
autonumber
A->>B: one
B->>C: two
C-->>A: three
Note left of B: left note
```
