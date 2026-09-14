import { buildAdvisorHistory, type MessageForHistory } from './service';

describe('buildAdvisorHistory', () => {
  it('returns empty array when messages or parentMessageId is missing', () => {
    expect(buildAdvisorHistory({})).toEqual([]);
    expect(buildAdvisorHistory({ messages: [], parentMessageId: 'msg-1' })).toEqual([]);
    expect(
      buildAdvisorHistory({
        messages: [{ messageId: 'msg-1', text: 'hi' }],
        parentMessageId: null,
      }),
    ).toEqual([]);
    expect(
      buildAdvisorHistory({
        messages: [{ messageId: 'msg-1', text: 'hi' }],
        parentMessageId: '00000000-0000-0000-0000-000000000000',
      }),
    ).toEqual([]);
  });

  it('walks parentMessageId ancestry in chronological order', () => {
    const messages: MessageForHistory[] = [
      {
        messageId: 'msg-1',
        parentMessageId: '00000000-0000-0000-0000-000000000000',
        text: 'Konnichiwa',
        isCreatedByUser: true,
      },
      {
        messageId: 'msg-2',
        parentMessageId: 'msg-1',
        text: 'Konnichiwa! Genki desu ka?',
        isCreatedByUser: false,
      },
      { messageId: 'msg-3', parentMessageId: 'msg-2', text: 'Genki desu.', isCreatedByUser: true },
    ];

    const result = buildAdvisorHistory({
      messages,
      parentMessageId: 'msg-2',
      limit: 8,
    });

    expect(result).toEqual([
      { role: 'user', text: 'Konnichiwa' },
      { role: 'assistant', text: 'Konnichiwa! Genki desu ka?' },
    ]);
  });

  it('excludes discarded edit branches and siblings', () => {
    const messages: MessageForHistory[] = [
      {
        messageId: 'msg-1',
        parentMessageId: '00000000-0000-0000-0000-000000000000',
        text: 'Turn 1 user',
        isCreatedByUser: true,
      },
      {
        messageId: 'msg-2',
        parentMessageId: 'msg-1',
        text: 'Turn 1 assistant',
        isCreatedByUser: false,
      },
      // Abandoned branch from first edit
      {
        messageId: 'msg-3-v1',
        parentMessageId: 'msg-2',
        text: 'Old edit draft',
        isCreatedByUser: true,
      },
      {
        messageId: 'msg-4-v1',
        parentMessageId: 'msg-3-v1',
        text: 'Reply to old draft',
        isCreatedByUser: false,
      },
      // Active branch
      {
        messageId: 'msg-3-v2',
        parentMessageId: 'msg-2',
        text: 'Active edited turn',
        isCreatedByUser: true,
      },
      {
        messageId: 'msg-4-v2',
        parentMessageId: 'msg-3-v2',
        text: 'Reply to active edit',
        isCreatedByUser: false,
      },
    ];

    // Current message is new user message whose parent is msg-4-v2
    const result = buildAdvisorHistory({
      messages,
      parentMessageId: 'msg-4-v2',
      limit: 8,
    });

    expect(result).toEqual([
      { role: 'user', text: 'Turn 1 user' },
      { role: 'assistant', text: 'Turn 1 assistant' },
      { role: 'user', text: 'Active edited turn' },
      { role: 'assistant', text: 'Reply to active edit' },
    ]);
  });

  it('respects the history limit and keeps the most recent turns', () => {
    const messages: MessageForHistory[] = [
      { messageId: 'msg-1', parentMessageId: null, text: 'Turn 1', isCreatedByUser: true },
      { messageId: 'msg-2', parentMessageId: 'msg-1', text: 'Turn 2', isCreatedByUser: false },
      { messageId: 'msg-3', parentMessageId: 'msg-2', text: 'Turn 3', isCreatedByUser: true },
      { messageId: 'msg-4', parentMessageId: 'msg-3', text: 'Turn 4', isCreatedByUser: false },
    ];

    const result = buildAdvisorHistory({
      messages,
      parentMessageId: 'msg-4',
      limit: 2,
    });

    expect(result).toEqual([
      { role: 'user', text: 'Turn 3' },
      { role: 'assistant', text: 'Turn 4' },
    ]);
  });

  it('extracts text from content array if text property is empty', () => {
    const messages: MessageForHistory[] = [
      {
        messageId: 'msg-1',
        parentMessageId: null,
        text: '',
        content: [
          { type: 'text', text: 'Content part 1 ' },
          { type: 'text', text: 'Content part 2' },
        ],
        isCreatedByUser: true,
      },
    ];

    const result = buildAdvisorHistory({
      messages,
      parentMessageId: 'msg-1',
      limit: 8,
    });

    expect(result).toEqual([{ role: 'user', text: 'Content part 1 Content part 2' }]);
  });

  it('handles cyclic parent references without infinite looping', () => {
    const messages: MessageForHistory[] = [
      { messageId: 'msg-1', parentMessageId: 'msg-2', text: 'Loop 1', isCreatedByUser: true },
      { messageId: 'msg-2', parentMessageId: 'msg-1', text: 'Loop 2', isCreatedByUser: false },
    ];

    const result = buildAdvisorHistory({
      messages,
      parentMessageId: 'msg-2',
      limit: 8,
    });

    expect(result.length).toBe(2);
  });
});
