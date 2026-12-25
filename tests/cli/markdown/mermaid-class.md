```mermaid
classDiagram
  class Animal {
    <<interface>>
    +String name
    +eat() void
  }
  Animal <|-- Dog
  Animal "1" *-- "many" Leg : has
  Dog : +bark()
  class List~T~
  Dog ..> List~T~
```

```mermaid
erDiagram
  CUSTOMER ||--o{ ORDER : places
  ORDER ||--|{ LINE-ITEM : contains
  CUSTOMER {
    string name
    int id PK "the key"
  }
```

```mermaid
classDiagram
direction RL
A --> B
B o-- C
```
