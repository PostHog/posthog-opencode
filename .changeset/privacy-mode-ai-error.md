---
'@posthog/opencode': patch
---

Privacy mode now covers `$ai_error`. With `POSTHOG_PRIVACY_MODE=true`, `$ai_error` no longer holds the error text, which could repeat prompts and tool output. A failed generation or session sends the error's name with its HTTP status, provider code and parameter name when present, and a failed tool sends `ToolError`.
