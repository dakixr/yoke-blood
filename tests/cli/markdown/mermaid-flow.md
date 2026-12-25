```mermaid
flowchart TD
A[Start] --> B{ok?}
B -->|yes| C[Done]
B -->|no| A
```

```mermaid
graph LR
  a[Client] -->|HTTP request| b(Server)
  b -.-> c[(Database)]
  b ==> d((Cache))
  c --> e
  d --> e & f
  f --- g
  g --o h
  h --x a
```

```mermaid
flowchart BT
  one["A long label that needs to wrap over several lines of text in here"] --> two
  two --> three
  one --> three
  three --> three
```

```mermaid
flowchart RL
  x --> y -- some text --> z
  z --> x
```

```mermaid
flowchart TD
  subgraph outer [Outer box]
    a --> b
    subgraph inner
      c --> d
    end
    b --> c
  end
  e --> outer
  d --> f
  style a fill:#f00
```

```mermaid
flowchart TD
  a --> b & c & d
  b --> e
  c --> e
  d --> f
  a --> f
  b --> f
  e --> a
```

```mermaid
flowchart LR
 A --> B
 B --> | cut
```

```mermaid
graph TD
A[<b>Bold</b> &amp; "x"] --> B["`md **x**`"]
A <--> C{{hex}}
C -->|self| C
日本[日本語ラベル] --> A
```
