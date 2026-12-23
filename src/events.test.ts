import { describe, it, expect } from 'vitest'
import { buildAiGeneration, buildAiSpan, buildAiTrace, mapStopReason } from './events.js'
import type { PluginConfig, TraceState, AssistantInfo } from './types.js'
import type { StepFinishPart, ToolStateCompleted, ToolStateError } from '@opencode-ai/sdk'

const defaultConfig: PluginConfig = {
    apiKey: 'test-key',
    host: 'https://us.i.posthog.com',
    privacyMode: false,
    enabled: true,
    distinctId: 'test-host',
    projectName: 'my-project',
    tags: {},
    maxAttributeLength: 12000,
}

const privacyConfig: PluginConfig = {
    ...defaultConfig,
    privacyMode: true,
}

const configWithTags: PluginConfig = {
    ...defaultConfig,
    tags: { team: 'platform', env: 'staging' },
}

function makeStepFinish(overrides?: Partial<StepFinishPart>): StepFinishPart {
    return {
        id: 'part-1',
        sessionID: 'session-1',
        messageID: 'msg-1',
        type: 'step-finish',
        reason: 'stop',
        cost: 0.003,
        tokens: {
            input: 100,
            output: 50,
            reasoning: 10,
            cache: { read: 5, write: 3 },
        },
        ...overrides,
    }
}

function makeTrace(overrides?: Partial<TraceState>): TraceState {
    return {
        traceId: 'trace-123',
        sessionId: 'session-1',
        startTime: Date.now() - 5000,
        totalInputTokens: 500,
        totalOutputTokens: 200,
        totalCost: 0.01,
        hadError: false,
        agentName: 'my-project',
        currentGenerationSpanId: 'gen-span-1',
        userPrompt: 'Hello',
        lastAssistantText: 'Hi there!',
        stepInputMessages: [{ role: 'user', content: 'Hello' }],
        stepInputSnapshot: [{ role: 'user', content: 'Hello' }],
        stepAssistantText: 'Hi there!',
        stepToolCalls: [],
        stepToolCallIds: new Set<string>(),
        messageIds: new Set<string>(),
        ...overrides,
    }
}

function makeAssistantInfo(overrides?: Partial<AssistantInfo>): AssistantInfo {
    return {
        messageID: 'msg-1',
        modelID: 'claude-sonnet-4-20250514',
        providerID: 'anthropic',
        ...overrides,
    }
}

describe('mapStopReason', () => {
    it('maps known stop reasons', () => {
        expect(mapStopReason('stop')).toBe('stop')
        expect(mapStopReason('length')).toBe('length')
        expect(mapStopReason('tool-calls')).toBe('tool_calls')
        expect(mapStopReason('error')).toBe('error')
    })

    it('returns null for undefined', () => {
        expect(mapStopReason(undefined)).toBeNull()
    })

    it('passes through unknown reasons', () => {
        expect(mapStopReason('custom_reason')).toBe('custom_reason')
    })
})

describe('buildAiGeneration', () => {
    it('builds generation event with all fields', () => {
        const part = makeStepFinish()
        const trace = makeTrace()
        const assistant = makeAssistantInfo()

        const result = buildAiGeneration(part, assistant, trace, defaultConfig)

        expect(result.event).toBe('$ai_generation')
        expect(result.distinctId).toBe('test-host')
        expect(result.properties.$ai_model).toBe('claude-sonnet-4-20250514')
        expect(result.properties.$ai_provider).toBe('anthropic')
        expect(result.properties.$ai_input_tokens).toBe(100)
        expect(result.properties.$ai_output_tokens).toBe(50)
        expect(result.properties.$ai_reasoning_tokens).toBe(10)
        expect(result.properties.cache_read_input_tokens).toBe(5)
        expect(result.properties.cache_creation_input_tokens).toBe(3)
        expect(result.properties.$ai_total_cost_usd).toBe(0.003)
        expect(result.properties.$ai_stop_reason).toBe('stop')
        expect(result.properties.$ai_is_error).toBe(false)
        expect(result.properties.$ai_trace_id).toBe('trace-123')
        expect(result.properties.$ai_span_id).toBe('gen-span-1')
        expect(result.properties.$ai_session_id).toBe('session-1')
        expect(result.properties.$ai_lib).toBe('posthog-opencode')
        expect(result.properties.$ai_framework).toBe('opencode')
        expect(result.properties.$ai_project_name).toBe('my-project')
        expect(result.properties.$ai_agent_name).toBe('my-project')
    })

    it('uses pre-allocated span ID from trace', () => {
        const trace = makeTrace({ currentGenerationSpanId: 'pre-allocated-id' })
        const result = buildAiGeneration(makeStepFinish(), makeAssistantInfo(), trace, defaultConfig)
        expect(result.properties.$ai_span_id).toBe('pre-allocated-id')
    })

    it('falls back to random UUID when no pre-allocated span ID', () => {
        const trace = makeTrace({ currentGenerationSpanId: undefined })
        const result = buildAiGeneration(makeStepFinish(), makeAssistantInfo(), trace, defaultConfig)
        expect(result.properties.$ai_span_id).toBeDefined()
        expect(typeof result.properties.$ai_span_id).toBe('string')
    })

    it('includes input and output content from step snapshot', () => {
        const trace = makeTrace({
            userPrompt: 'What is 2+2?',
            stepInputSnapshot: [{ role: 'user', content: 'What is 2+2?' }],
            stepAssistantText: '4',
            lastAssistantText: '4',
        })
        const result = buildAiGeneration(makeStepFinish(), makeAssistantInfo(), trace, defaultConfig)
        expect(result.properties.$ai_input).toEqual([{ role: 'user', content: 'What is 2+2?' }])
        expect(result.properties.$ai_output_choices).toEqual([{ role: 'assistant', content: '4' }])
    })

    it('includes prior tool results in input for multi-step generations', () => {
        const trace = makeTrace({
            // Snapshot was taken at step-start, before current-step tools ran
            stepInputSnapshot: [
                { role: 'user', content: 'Read the file' },
                { role: 'tool', content: '[read] file contents here' },
            ],
            stepAssistantText: 'I read the file.',
        })
        const result = buildAiGeneration(makeStepFinish(), makeAssistantInfo(), trace, defaultConfig)
        expect(result.properties.$ai_input).toEqual([
            { role: 'user', content: 'Read the file' },
            { role: 'tool', content: '[read] file contents here' },
        ])
        expect(result.properties.$ai_output_choices).toEqual([{ role: 'assistant', content: 'I read the file.' }])
    })

    it('redacts content in privacy mode', () => {
        const trace = makeTrace()
        const result = buildAiGeneration(makeStepFinish(), makeAssistantInfo(), trace, privacyConfig)
        expect(result.properties.$ai_input).toBeNull()
        expect(result.properties.$ai_output_choices).toBeNull()
    })

    it('reports the tools called during the step, in call order', () => {
        const trace = makeTrace({ stepToolCalls: ['read', 'edit', 'read'] })
        const result = buildAiGeneration(makeStepFinish(), makeAssistantInfo(), trace, defaultConfig)
        expect(result.properties.$ai_tools_called).toBe('read,edit,read')
    })

    it('reports no tools called when the step called none', () => {
        const trace = makeTrace({ stepToolCalls: [] })
        const result = buildAiGeneration(makeStepFinish(), makeAssistantInfo(), trace, defaultConfig)
        expect(result.properties.$ai_tools_called).toBeNull()
    })

    it('still reports tool names in privacy mode', () => {
        // Names carry no user content — $ai_span_name already sends them unredacted.
        const trace = makeTrace({ stepToolCalls: ['bash'] })
        const result = buildAiGeneration(makeStepFinish(), makeAssistantInfo(), trace, privacyConfig)
        expect(result.properties.$ai_tools_called).toBe('bash')
        expect(result.properties.$ai_output_choices).toBeNull()
    })

    it('copies the tool names so later steps cannot mutate a captured event', () => {
        const trace = makeTrace({ stepToolCalls: ['read'] })
        const result = buildAiGeneration(makeStepFinish(), makeAssistantInfo(), trace, defaultConfig)
        trace.stepToolCalls.push('edit')
        expect(result.properties.$ai_tools_called).toBe('read')
    })

    it('marks error generations', () => {
        const assistant = makeAssistantInfo({
            error: { name: 'UnknownError', data: { message: 'Rate limited' } },
        })
        const result = buildAiGeneration(makeStepFinish(), assistant, makeTrace(), defaultConfig)
        expect(result.properties.$ai_is_error).toBe(true)
        expect(result.properties.$ai_error).toContain('Rate limited')
    })

    it('falls back to unknown model when no assistant info', () => {
        const result = buildAiGeneration(makeStepFinish(), undefined, makeTrace(), defaultConfig)
        expect(result.properties.$ai_model).toBe('unknown')
        expect(result.properties.$ai_provider).toBe('unknown')
    })

    it('includes custom tags', () => {
        const result = buildAiGeneration(makeStepFinish(), makeAssistantInfo(), makeTrace(), configWithTags)
        expect(result.properties.team).toBe('platform')
        expect(result.properties.env).toBe('staging')
    })
})

describe('buildAiSpan', () => {
    const completedState: ToolStateCompleted = {
        status: 'completed',
        input: { command: 'ls -la' },
        output: 'file1.txt\nfile2.txt',
        title: 'bash',
        metadata: {},
        time: { start: 1000, end: 1250 },
    }

    const errorState: ToolStateError = {
        status: 'error',
        input: { command: 'bad-cmd' },
        error: 'command not found',
        time: { start: 1000, end: 1050 },
    }

    it('builds span event for completed tool', () => {
        const trace = makeTrace()
        const result = buildAiSpan('bash', completedState, trace, defaultConfig)

        expect(result.event).toBe('$ai_span')
        expect(result.distinctId).toBe('test-host')
        expect(result.properties.$ai_trace_id).toBe('trace-123')
        expect(result.properties.$ai_parent_id).toBe('gen-span-1')
        expect(result.properties.$ai_span_name).toBe('bash')
        expect(result.properties.$ai_latency).toBe(0.25)
        expect(result.properties.$ai_is_error).toBe(false)
        expect(result.properties.$ai_error).toBeNull()
        expect(result.properties.$ai_input_state).toBe('{"command":"ls -la"}')
        expect(result.properties.$ai_output_state).toBe('file1.txt\nfile2.txt')
        expect(result.properties.$ai_lib).toBe('posthog-opencode')
        expect(result.properties.$ai_framework).toBe('opencode')
    })

    it('uses currentGenerationSpanId as parent', () => {
        const trace = makeTrace({ currentGenerationSpanId: 'parent-gen-42' })
        const result = buildAiSpan('read', completedState, trace, defaultConfig)
        expect(result.properties.$ai_parent_id).toBe('parent-gen-42')
    })

    it('sets parent to null when no generation span ID', () => {
        const trace = makeTrace({ currentGenerationSpanId: undefined })
        const result = buildAiSpan('read', completedState, trace, defaultConfig)
        expect(result.properties.$ai_parent_id).toBeNull()
    })

    it('redacts tool input/output in privacy mode', () => {
        const result = buildAiSpan('read', completedState, makeTrace(), privacyConfig)
        expect(result.properties.$ai_input_state).toBeNull()
        expect(result.properties.$ai_output_state).toBeNull()
    })

    it('redacts sensitive keys in tool input', () => {
        const stateWithSecrets: ToolStateCompleted = {
            ...completedState,
            input: {
                command: 'curl',
                api_key: 'sk-secret-123',
                headers: { authorization: 'Bearer tok' },
            },
        }
        const result = buildAiSpan('bash', stateWithSecrets, makeTrace(), defaultConfig)
        const inputState = result.properties.$ai_input_state as string
        expect(inputState).toContain('[REDACTED]')
        expect(inputState).not.toContain('sk-secret-123')
        expect(inputState).not.toContain('Bearer tok')
        expect(inputState).toContain('curl')
    })

    it('captures error info', () => {
        const result = buildAiSpan('bash', errorState, makeTrace(), defaultConfig)
        expect(result.properties.$ai_is_error).toBe(true)
        expect(result.properties.$ai_error).toBe('command not found')
        expect(result.properties.$ai_latency).toBe(0.05)
    })

    it('includes custom tags', () => {
        const result = buildAiSpan('read', completedState, makeTrace(), configWithTags)
        expect(result.properties.team).toBe('platform')
        expect(result.properties.env).toBe('staging')
    })
})

describe('buildAiTrace', () => {
    it('builds trace event with accumulated totals', () => {
        const trace = makeTrace()
        const result = buildAiTrace(trace, defaultConfig)

        expect(result.event).toBe('$ai_trace')
        expect(result.distinctId).toBe('test-host')
        expect(result.properties.$ai_trace_id).toBe('trace-123')
        expect(result.properties.$ai_session_id).toBe('session-1')
        expect(result.properties.$ai_latency).toBeGreaterThan(0)
        expect(result.properties.$ai_total_input_tokens).toBe(500)
        expect(result.properties.$ai_total_output_tokens).toBe(200)
        expect(result.properties.$ai_is_error).toBe(false)
        expect(result.properties.$ai_span_name).toBe('my-project')
        expect(result.properties.$ai_lib).toBe('posthog-opencode')
        expect(result.properties.$ai_framework).toBe('opencode')
    })

    it('includes user prompt and assistant text', () => {
        const trace = makeTrace({
            userPrompt: 'Explain X',
            lastAssistantText: 'X is...',
        })
        const result = buildAiTrace(trace, defaultConfig)
        expect(result.properties.$ai_input_state).toBe('Explain X')
        expect(result.properties.$ai_output_state).toBe('X is...')
    })

    it('redacts content in privacy mode', () => {
        const trace = makeTrace({
            userPrompt: 'secret prompt',
            lastAssistantText: 'secret response',
        })
        const result = buildAiTrace(trace, privacyConfig)
        expect(result.properties.$ai_input_state).toBeNull()
        expect(result.properties.$ai_output_state).toBeNull()
        // Metrics still flow
        expect(result.properties.$ai_total_input_tokens).toBe(500)
        expect(result.properties.$ai_total_output_tokens).toBe(200)
    })

    it('captures error traces', () => {
        const trace = makeTrace({
            hadError: true,
            lastError: 'Context overflow',
        })
        const result = buildAiTrace(trace, defaultConfig)
        expect(result.properties.$ai_is_error).toBe(true)
        expect(result.properties.$ai_error).toBe('Context overflow')
    })

    it('includes custom tags', () => {
        const result = buildAiTrace(makeTrace(), configWithTags)
        expect(result.properties.team).toBe('platform')
        expect(result.properties.env).toBe('staging')
    })
})

describe('$ai_error in privacy mode', () => {
    // Not a name the tool redaction patterns match, so only privacy mode can remove it.
    const secret = 'cat .env: DB_PASS=hunter2'
    const errorState: ToolStateError = {
        status: 'error',
        input: { command: 'cat .env' },
        error: secret,
        time: { start: 1000, end: 1050 },
    }

    it('sends a summary without the message for a failed generation', () => {
        const assistant = makeAssistantInfo({
            error: {
                name: 'APIError',
                data: {
                    message: secret,
                    statusCode: 429,
                    isRetryable: true,
                    responseHeaders: { 'set-cookie': secret },
                    responseBody: JSON.stringify({ error: { code: 'rate_limit_exceeded', message: secret } }),
                },
            },
        })
        const result = buildAiGeneration(makeStepFinish(), assistant, makeTrace(), privacyConfig)

        expect(result.properties.$ai_is_error).toBe(true)
        expect(result.properties.$ai_error).toBe('APIError: 429 rate_limit_exceeded')
    })

    it('keeps the code of a connection failure', () => {
        const assistant = makeAssistantInfo({
            error: {
                name: 'APIError',
                data: {
                    message: secret,
                    isRetryable: true,
                    metadata: { code: 'ECONNRESET', syscall: 'read', message: secret },
                },
            },
        })
        const result = buildAiGeneration(makeStepFinish(), assistant, makeTrace(), privacyConfig)

        expect(result.properties.$ai_error).toBe('APIError ECONNRESET')
        expect(JSON.stringify(result.properties)).not.toContain('hunter2')
    })

    it('keeps the parameter name from the provider response', () => {
        const assistant = makeAssistantInfo({
            error: {
                name: 'APIError',
                data: {
                    message: secret,
                    statusCode: 400,
                    responseBody: JSON.stringify({
                        error: { type: 'invalid_request_error', param: 'messages[0].content', message: secret },
                    }),
                },
            },
        })
        const result = buildAiGeneration(makeStepFinish(), assistant, makeTrace(), privacyConfig)

        expect(result.properties.$ai_error).toBe('APIError: 400 invalid_request_error param=messages[0].content')
    })

    it('leaves out a parameter that is not a plain token', () => {
        const assistant = makeAssistantInfo({
            error: { name: 'APIError', data: { responseBody: JSON.stringify({ error: { param: secret } }) } },
        })
        const result = buildAiGeneration(makeStepFinish(), assistant, makeTrace(), privacyConfig)

        expect(result.properties.$ai_error).toBe('APIError')
    })

    it('leaves out a code that is not a plain token', () => {
        const assistant = makeAssistantInfo({
            error: { name: 'APIError', data: { responseBody: JSON.stringify({ error: { code: secret } }) } },
        })
        const result = buildAiGeneration(makeStepFinish(), assistant, makeTrace(), privacyConfig)

        expect(result.properties.$ai_error).toBe('APIError')
    })

    it('sends a fixed label when the error name is not a plain name', () => {
        const assistant = makeAssistantInfo({ error: { name: secret } })
        const result = buildAiGeneration(makeStepFinish(), assistant, makeTrace(), privacyConfig)

        expect(result.properties.$ai_error).toBe('Error')
    })

    it('sends a fixed label for a failed tool', () => {
        const result = buildAiSpan('bash', errorState, makeTrace(), privacyConfig)

        expect(result.properties.$ai_is_error).toBe(true)
        expect(result.properties.$ai_error).toBe('ToolError')
        expect(JSON.stringify(result.properties)).not.toContain('hunter2')
    })

    it('sends the stored summary for a failed trace', () => {
        const trace = makeTrace({ hadError: true, lastError: secret, lastErrorSummary: 'APIError: 429' })
        const result = buildAiTrace(trace, privacyConfig)

        expect(result.properties.$ai_is_error).toBe(true)
        expect(result.properties.$ai_error).toBe('APIError: 429')
    })

    it('sends a fixed label for a failed trace that has no summary', () => {
        const result = buildAiTrace(makeTrace({ hadError: true, lastError: secret }), privacyConfig)

        expect(result.properties.$ai_error).toBe('Error')
    })

    it('keeps $ai_error null when there is no error', () => {
        const generation = buildAiGeneration(makeStepFinish(), makeAssistantInfo(), makeTrace(), privacyConfig)
        const trace = buildAiTrace(makeTrace(), privacyConfig)

        expect(generation.properties.$ai_error).toBeNull()
        expect(trace.properties.$ai_error).toBeNull()
    })
})
