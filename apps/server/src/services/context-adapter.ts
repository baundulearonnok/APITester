import type {
  ChatMessageInput,
  ContentPart,
  MessageRecord,
  ProtocolFamily,
  ProviderCapabilities,
  ToolCall,
} from '@apitester/shared';

export interface ContextAdaptationInput {
  messages: ReadonlyArray<MessageRecord | ChatMessageInput>;
  sourceProtocol: ProtocolFamily;
  targetProtocol: ProtocolFamily;
  systemPrompt?: string | null;
  targetCapabilities?: Partial<
    Pick<ProviderCapabilities, 'supportsTools' | 'supportsVision' | 'supportsSystemPrompt'>
  >;
}

export interface ContextAdaptationStats {
  inputMessageCount: number;
  outputMessageCount: number;
  toolMessageCount: number;
  imagePartCount: number;
  systemMessageCount: number;
  reasoningOmittedCount: number;
}

export interface ContextAdaptationResult {
  sourceProtocol: ProtocolFamily;
  targetProtocol: ProtocolFamily;
  messages: ChatMessageInput[];
  systemPrompt: string | null;
  warnings: string[];
  droppedCount: number;
  adaptedCount: number;
  transferable: boolean;
  stats: ContextAdaptationStats;
}

function isMessageRecord(msg: MessageRecord | ChatMessageInput): msg is MessageRecord {
  return 'conversationId' in msg && 'status' in msg;
}

function normalizeParts(
  content: string | ContentPart[],
): ContentPart[] {
  if (typeof content === 'string') {
    return content.length > 0 ? [{ type: 'text', text: content }] : [];
  }
  return content;
}

function partsToText(parts: readonly ContentPart[]): string {
  return parts
    .filter((part): part is Extract<ContentPart, { type: 'text' }> => part.type === 'text')
    .map((part) => part.text)
    .join('\n')
    .trim();
}

function safeParseToolInput(argumentsJson: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(argumentsJson) as unknown;
    if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
    return { value: parsed };
  } catch {
    return { rawArguments: argumentsJson };
  }
}

function mergeAnthropicTurns(messages: ChatMessageInput[]): {
  merged: ChatMessageInput[];
  mergedCount: number;
} {
  const merged: ChatMessageInput[] = [];
  let mergedCount = 0;

  for (const msg of messages) {
    const prev = merged[merged.length - 1];
    if (prev && prev.role === msg.role) {
      const prevParts = normalizeParts(prev.content);
      const nextParts = normalizeParts(msg.content);
      const combined = [...prevParts, ...nextParts];
      if (
        typeof prev.content === 'string' &&
        typeof msg.content === 'string' &&
        !prev.toolCalls?.length &&
        !msg.toolCalls?.length
      ) {
        prev.content = [prev.content, msg.content].filter(Boolean).join('\n\n');
      } else {
        prev.content = combined;
      }
      mergedCount += 1;
    } else {
      merged.push({ ...msg });
    }
  }

  return { merged, mergedCount };
}

/**
 * Adapts conversation history and system prompt across protocol families
 * (`openai_compatible` <-> `openai_responses` <-> `anthropic_messages`, etc.).
 * Unsupported items (tool calls, images, system messages, reasoning traces)
 * are never silently discarded: every transformation or drop is explicitly
 * reported in `warnings`, `adaptedCount`, and `droppedCount`.
 */
export function adaptMessagesForProtocol(
  input: ContextAdaptationInput,
): ContextAdaptationResult {
  const { sourceProtocol, targetProtocol, targetCapabilities } = input;
  const supportsTools = targetCapabilities?.supportsTools ?? true;
  const supportsVision = targetCapabilities?.supportsVision ?? true;
  const supportsSystemPrompt = targetCapabilities?.supportsSystemPrompt ?? true;

  const warnings: string[] = [];
  let droppedCount = 0;
  let adaptedCount = 0;

  let emptyErrorDropped = 0;
  let reasoningOmittedCount = 0;
  let imagePartCount = 0;
  let droppedImagesCount = 0;
  let toolMessageCount = 0;
  let adaptedToolCount = 0;
  let droppedToolCount = 0;
  let inlineSystemCount = 0;

  const systemParts: string[] = [];
  if (input.systemPrompt && input.systemPrompt.trim()) {
    systemParts.push(input.systemPrompt.trim());
  }

  const intermediate: ChatMessageInput[] = [];
  const crossProtocol = sourceProtocol !== targetProtocol;

  for (const raw of input.messages) {
    if (isMessageRecord(raw)) {
      const hasContent = raw.content.trim().length > 0;
      const hasTools = (raw.toolCalls?.length ?? 0) > 0;
      if ((raw.status === 'error' || raw.status === 'aborted') && !hasContent && !hasTools) {
        droppedCount += 1;
        emptyErrorDropped += 1;
        continue;
      }
      if (raw.reasoningContent && raw.reasoningContent.trim().length > 0) {
        reasoningOmittedCount += 1;
      }
    }

    // Handle system messages
    if (raw.role === 'system') {
      inlineSystemCount += 1;
      const sysText =
        typeof raw.content === 'string' ? raw.content.trim() : partsToText(raw.content);
      if (!sysText) {
        droppedCount += 1;
        continue;
      }

      if (
        targetProtocol === 'anthropic_messages' ||
        targetProtocol === 'openai_responses' ||
        !supportsSystemPrompt
      ) {
        systemParts.push(sysText);
        adaptedCount += 1;
      } else {
        intermediate.push({ role: 'system', content: sysText });
      }
      continue;
    }

    // Inspect content parts (images, tool_use, tool_result)
    const parts = normalizeParts(raw.content);
    const keptParts: ContentPart[] = [];
    const extractedToolCalls: ToolCall[] = [...(raw.toolCalls ?? [])];
    let hasToolUsePart = false;
    let hasToolResultPart = false;

    for (const part of parts) {
      if (part.type === 'image_url') {
        imagePartCount += 1;
        if (!supportsVision) {
          droppedCount += 1;
          droppedImagesCount += 1;
          continue;
        }
        keptParts.push(part);
      } else if (part.type === 'tool_use') {
        hasToolUsePart = true;
        if (!supportsTools) {
          droppedCount += 1;
          droppedToolCount += 1;
          continue;
        }
        if (targetProtocol === 'anthropic_messages') {
          keptParts.push(part);
        } else {
          extractedToolCalls.push({
            id: part.id,
            name: part.name,
            argumentsJson: JSON.stringify(part.input),
          });
          adaptedToolCount += 1;
          adaptedCount += 1;
        }
      } else if (part.type === 'tool_result') {
        hasToolResultPart = true;
        if (!supportsTools) {
          droppedCount += 1;
          droppedToolCount += 1;
          continue;
        }
        if (targetProtocol === 'anthropic_messages') {
          keptParts.push(part);
        } else {
          intermediate.push({
            role: 'tool',
            toolCallId: part.toolCallId,
            content: part.content,
          });
          adaptedToolCount += 1;
          adaptedCount += 1;
        }
      } else {
        keptParts.push(part);
      }
    }

    // Handle role === 'tool' messages (OpenAI-style tool results)
    if (raw.role === 'tool') {
      toolMessageCount += 1;
      const textBody =
        typeof raw.content === 'string' ? raw.content : partsToText(keptParts);

      if (!supportsTools) {
        droppedCount += 1;
        droppedToolCount += 1;
        continue;
      }

      if (targetProtocol === 'anthropic_messages') {
        const toolCallId =
          (!isMessageRecord(raw) ? raw.toolCallId : undefined) ?? 'tool_call_unknown';
        intermediate.push({
          role: 'user',
          content: [
            {
              type: 'tool_result',
              toolCallId,
              content: textBody,
            },
          ],
        });
        adaptedToolCount += 1;
        adaptedCount += 1;
      } else {
        if (crossProtocol) {
          adaptedToolCount += 1;
          adaptedCount += 1;
        }
        intermediate.push({
          role: 'tool',
          toolCallId: !isMessageRecord(raw) ? raw.toolCallId : undefined,
          content: textBody,
        });
      }
      continue;
    }

    // Handle assistant toolCalls
    const toolCallsCount = extractedToolCalls.length;
    if (toolCallsCount > 0) {
      toolMessageCount += 1;
      if (!supportsTools) {
        droppedCount += toolCallsCount;
        droppedToolCount += toolCallsCount;
        // Preserve any accompanying text content if present; drop if empty.
        const textOnly =
          typeof raw.content === 'string' ? raw.content.trim() : partsToText(keptParts);
        if (textOnly) {
          intermediate.push({
            role: raw.role,
            content: textOnly,
          });
        }
        continue;
      }

      if (targetProtocol === 'anthropic_messages' && !hasToolUsePart) {
        const toolUseParts: ContentPart[] = extractedToolCalls.map((tc) => ({
          type: 'tool_use',
          id: tc.id,
          name: tc.name,
          input: safeParseToolInput(tc.argumentsJson),
        }));
        intermediate.push({
          role: 'assistant',
          content: [...keptParts, ...toolUseParts],
        });
        adaptedToolCount += 1;
        adaptedCount += 1;
        continue;
      }

      if (crossProtocol && targetProtocol !== 'anthropic_messages') {
        adaptedToolCount += 1;
        adaptedCount += 1;
      }

      intermediate.push({
        role: raw.role,
        content:
          typeof raw.content === 'string' && keptParts.length <= 1
            ? raw.content
            : keptParts.length === 1 && keptParts[0]?.type === 'text'
              ? keptParts[0].text
              : keptParts,
        toolCalls: extractedToolCalls,
      });
      continue;
    }

    // Standard user / assistant message
    if (hasToolResultPart && targetProtocol !== 'anthropic_messages' && keptParts.length === 0) {
      continue;
    }

    if (keptParts.length === 0) {
      // Message became empty after dropping unsupported parts (e.g. image-only without vision)
      continue;
    }

    const normalizedContent: string | ContentPart[] =
      keptParts.length === 1 && keptParts[0]?.type === 'text'
        ? keptParts[0].text
        : keptParts;

    intermediate.push({
      role: raw.role,
      content: normalizedContent,
      ...(!isMessageRecord(raw) && raw.name ? { name: raw.name } : {}),
    });
  }

  let adaptedSystemPrompt: string | null =
    systemParts.length > 0 ? systemParts.join('\n\n') : null;

  if (inlineSystemCount > 0 && (targetProtocol === 'anthropic_messages' || targetProtocol === 'openai_responses')) {
    warnings.push(
      `Extracted ${inlineSystemCount} inline system message(s) into top-level system instructions for ${targetProtocol}.`,
    );
  }

  if (!supportsSystemPrompt && adaptedSystemPrompt) {
    intermediate.unshift({
      role: 'user',
      content: `[System Instruction]\n${adaptedSystemPrompt}`,
    });
    adaptedSystemPrompt = null;
    adaptedCount += 1;
    warnings.push(
      'Target model does not support a dedicated system prompt; prepended system instructions as a user context message.',
    );
  }

  let finalMessages = intermediate;
  if (targetProtocol === 'anthropic_messages') {
    const { merged, mergedCount } = mergeAnthropicTurns(intermediate);
    finalMessages = merged;
    if (mergedCount > 0) {
      adaptedCount += mergedCount;
      warnings.push(
        `Merged ${mergedCount} consecutive same-role message(s) to satisfy Anthropic alternating user/assistant turn rules.`,
      );
    }
  }

  if (emptyErrorDropped > 0) {
    warnings.push(
      `Dropped ${emptyErrorDropped} empty errored or aborted message(s) from conversation history.`,
    );
  }
  if (reasoningOmittedCount > 0) {
    warnings.push(
      `Omitted reasoning trace(s) from ${reasoningOmittedCount} assistant message(s); reasoning blocks are not re-sent as prompt inputs.`,
    );
  }
  if (droppedImagesCount > 0) {
    warnings.push(
      `Dropped ${droppedImagesCount} image attachment(s) because the target model does not support vision.`,
    );
  }
  if (droppedToolCount > 0) {
    warnings.push(
      `Dropped ${droppedToolCount} unsupported tool call/result item(s) because the target model does not support tool calling.`,
    );
  }
  if (adaptedToolCount > 0) {
    warnings.push(
      `Adapted ${adaptedToolCount} tool call/result message(s) from ${sourceProtocol} to ${targetProtocol} schema.`,
    );
  }

  const transferable =
    input.messages.length === 0 ? true : finalMessages.length > 0;

  if (!transferable) {
    warnings.push(
      'No transferable messages remain after filtering unsupported content for the target protocol.',
    );
  }

  return {
    sourceProtocol,
    targetProtocol,
    messages: finalMessages,
    systemPrompt: adaptedSystemPrompt,
    warnings,
    droppedCount,
    adaptedCount,
    transferable,
    stats: {
      inputMessageCount: input.messages.length,
      outputMessageCount: finalMessages.length,
      toolMessageCount,
      imagePartCount,
      systemMessageCount: inlineSystemCount,
      reasoningOmittedCount,
    },
  };
}

/**
 * Produces a non-mutating preview of how switching protocols/models will adapt
 * an existing conversation's messages and what warnings or drops will occur.
 */
export function previewContextAdaptation(
  input: ContextAdaptationInput,
): ContextAdaptationResult {
  return adaptMessagesForProtocol(input);
}
