Some code:

```python
import os
from x import y

class Foo:
    """Doc"""
    def f(self, x: int) -> str:
        return f"{x + 1}" if x > 2 else None  # comment

@dec
def g():
	return [1, 2.5, 'a']
```

```rust
fn main() { let x: u32 = 5; println!("hi {}", x); }
```

```json
{"a": [1, true, null], "b": "text"}
```

```sh
echo "hi $USER" | grep -v x && ls -la # list
```

```diff
@@ -1 +1 @@
-old
+new
 same
```

```
plain text that is quite long and must wrap at the edge of the block because it is over eighty cells wide
```

    indented code

- in a list:

  ```js
  const a = () => 1;
  ```
