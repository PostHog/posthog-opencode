---
'@posthog/opencode': patch
---

Privacy mode now covers `$ai_error`. With `POSTHOG_PRIVACY_MODE=true`, a failed generation sends only the error's name, a failed tool sends `ToolError` and a failed trace sends `Error`, instead of the error text, which could hold the tool's full output.
