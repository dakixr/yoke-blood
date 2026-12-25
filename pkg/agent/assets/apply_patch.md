Use apply_patch for edits. Send one patch in input with literal newlines and workspace-relative paths.
*** Begin Patch
*** Add File: new.txt
+new line
*** Update File: existing.txt
@@
 unchanged context
-old
+new
*** Delete File: obsolete.txt
*** End Patch
Include only needed sections. Prefix each context line with a space. Use enough exact context to locate each hunk uniquely. To rename, put *** Move to: new/path immediately after the Update File line. Use *** End of File to anchor a hunk at the end.
