import { act, renderHook } from '@testing-library/react';
import { useRecoilValue, useSetRecoilState } from 'recoil';
import { useGetLatestMessage } from '~/hooks/Messages/useLatestMessage';
import { useChatFormContext, useAddedChatContext } from '~/Providers';
import { useAuthContext } from '~/hooks/AuthContext';
import useSubmitMessage from '../useSubmitMessage';

const mockSetActivePrompt = jest.fn();
const mockSetPendingPromptSubmission = jest.fn();
const mockQueryClient = {
  getQueryData: jest.fn(),
  setQueryData: jest.fn(),
  removeQueries: jest.fn(),
};

jest.mock('@tanstack/react-query', () => ({
  ...jest.requireActual('@tanstack/react-query'),
  useQueryClient: jest.fn(() => mockQueryClient),
}));

jest.mock('jotai', () => ({
  ...jest.requireActual('jotai'),
  useSetAtom: jest.fn(() => mockSetPendingPromptSubmission),
}));

jest.mock('recoil', () => ({
  ...jest.requireActual('recoil'),
  useRecoilValue: jest.fn(),
  useSetRecoilState: jest.fn(),
}));

jest.mock('librechat-data-provider', () => ({
  ...jest.requireActual('librechat-data-provider'),
  replaceSpecialVars: jest.fn(({ text }) => text),
}));

const mockUseChatContext = jest.fn();

jest.mock('~/Providers', () => ({
  useChatContext: () => mockUseChatContext(),
  useChatFormContext: jest.fn(),
  useAddedChatContext: jest.fn(),
}));

jest.mock('~/Providers/ChatContext', () => ({
  useChatContext: () => mockUseChatContext(),
}));

jest.mock('~/hooks/AuthContext', () => ({
  useAuthContext: jest.fn(),
}));

jest.mock('~/hooks/Messages/useLatestMessage', () => ({
  useGetLatestMessage: jest.fn(),
}));

jest.mock('~/store', () => ({
  __esModule: true,
  default: {
    autoSendPrompts: 'autoSendPrompts',
    activePromptByIndex: jest.fn(() => 'activePromptByIndex'),
  },
}));

const mockUseRecoilValue = useRecoilValue as jest.Mock;
const mockUseSetRecoilState = useSetRecoilState as jest.Mock;
const mockUseChatFormContext = useChatFormContext as jest.Mock;
const mockUseAddedChatContext = useAddedChatContext as jest.Mock;
const mockUseAuthContext = useAuthContext as jest.Mock;
const mockUseGetLatestMessage = useGetLatestMessage as jest.Mock;

describe('useSubmitMessage', () => {
  const ask = jest.fn();
  const reset = jest.fn();
  const setMessages = jest.fn();
  const getMessages = jest.fn();
  const newConversation = jest.fn();
  const setConversation = jest.fn();

  beforeEach(() => {
    jest.clearAllMocks();
    mockUseRecoilValue.mockReturnValue(false);
    mockUseSetRecoilState.mockReturnValue(mockSetActivePrompt);
    mockUseAuthContext.mockReturnValue({ user: { id: 'user-1' } });
    mockUseAddedChatContext.mockReturnValue({ conversation: null });
    mockUseChatFormContext.mockReturnValue({ reset, getValues: jest.fn(() => '') });
    mockUseGetLatestMessage.mockReturnValue(() => ({ messageId: 'assistant-message' }));
    getMessages.mockReturnValue([{ messageId: 'assistant-message' }]);
    mockUseChatContext.mockReturnValue({
      ask,
      index: 0,
      getMessages,
      setMessages,
      conversation: { conversationId: 'new' },
      isSubmitting: false,
      newConversation,
      setConversation,
    });
  });

  it('propagates blocked submits so direct callers can preserve their text', () => {
    ask.mockReturnValue(false);

    const { result } = renderHook(() => useSubmitMessage());

    let submitted: false | void = undefined;
    act(() => {
      submitted = result.current.submitMessage({ text: 'dictated follow-up' });
    });

    expect(submitted).toBe(false);
    expect(reset).not.toHaveBeenCalled();
  });

  it('reads the tail at call time and appends it to root when missing', () => {
    const rootMessages = [{ messageId: 'root-user' }];
    const latest = { messageId: 'assistant-tail', text: 'tail' };
    const reader = jest.fn(() => latest);
    mockUseGetLatestMessage.mockReturnValue(reader);
    getMessages.mockReturnValue(rootMessages);
    ask.mockReturnValue(true);

    const { result } = renderHook(() => useSubmitMessage());
    act(() => {
      result.current.submitMessage({ text: 'hello' });
    });

    expect(reader).toHaveBeenCalled();
    expect(setMessages).toHaveBeenCalledWith([...rootMessages, latest]);
    expect(ask).toHaveBeenCalled();
    expect(reset).toHaveBeenCalled();
  });

  it('does not append when the latest message is already in root', () => {
    const latest = { messageId: 'assistant-tail' };
    mockUseGetLatestMessage.mockReturnValue(() => latest);
    getMessages.mockReturnValue([latest]);
    ask.mockReturnValue(true);

    const { result } = renderHook(() => useSubmitMessage());
    act(() => {
      result.current.submitMessage({ text: 'hello' });
    });

    expect(setMessages).not.toHaveBeenCalled();
    expect(ask).toHaveBeenCalled();
  });

  it('does not append when there is no latest message', () => {
    mockUseGetLatestMessage.mockReturnValue(() => null);
    getMessages.mockReturnValue([{ messageId: 'root-user' }]);
    ask.mockReturnValue(true);

    const { result } = renderHook(() => useSubmitMessage());
    act(() => {
      result.current.submitMessage({ text: 'hello' });
    });

    expect(setMessages).not.toHaveBeenCalled();
    expect(ask).toHaveBeenCalled();
  });

  it('uses the recovery source as the stable user row and forwards the attempt fields', () => {
    ask.mockReturnValue(true);
    const { result } = renderHook(() => useSubmitMessage());

    act(() => {
      result.current.submitMessage({
        text: 'recover once',
        overrideClientRequestId: 'attempt-uuid',
        overrideRecoverySteerId: 'source-steer',
      });
    });

    expect(ask).toHaveBeenCalledWith(
      { text: 'recover once', overrideUserMessageId: 'source-steer' },
      expect.objectContaining({
        overrideClientRequestId: 'attempt-uuid',
        overrideRecoverySteerId: 'source-steer',
      }),
    );
  });

  describe('submitPrompt', () => {
    it('sets active prompt in composer without sending when autoSendPrompts is disabled', () => {
      mockUseRecoilValue.mockReturnValue(false);
      const { result } = renderHook(() => useSubmitMessage());

      act(() => {
        result.current.submitPrompt('Test prompt text');
      });

      expect(mockSetActivePrompt).toHaveBeenCalledWith('Test prompt text');
      expect(ask).not.toHaveBeenCalled();
      expect(newConversation).not.toHaveBeenCalled();
      expect(mockSetPendingPromptSubmission).not.toHaveBeenCalled();
    });

    it('submits directly to current conversation when options.newConversation is false', () => {
      mockUseRecoilValue.mockReturnValue(true);
      mockUseChatContext.mockReturnValue({
        ask,
        index: 0,
        getMessages,
        setMessages,
        conversation: { conversationId: 'existing-id' },
        isSubmitting: false,
        newConversation,
        setConversation,
      });

      const { result } = renderHook(() => useSubmitMessage());

      act(() => {
        result.current.submitPrompt('Test prompt text', null, { newConversation: false });
      });

      expect(ask).toHaveBeenCalledWith(
        expect.objectContaining({ text: 'Test prompt text' }),
        expect.anything(),
      );
      expect(newConversation).not.toHaveBeenCalled();
      expect(mockSetPendingPromptSubmission).not.toHaveBeenCalled();
    });

    it('submits immediately when on a clean new conversation and autoSendPrompts is enabled', () => {
      mockUseRecoilValue.mockReturnValue(true);
      getMessages.mockReturnValue([]);
      mockUseChatContext.mockReturnValue({
        ask,
        index: 0,
        getMessages,
        setMessages,
        conversation: { conversationId: 'new' },
        isSubmitting: false,
        newConversation,
        setConversation,
      });

      const { result } = renderHook(() => useSubmitMessage());

      act(() => {
        result.current.submitPrompt('Test prompt text');
      });

      expect(ask).toHaveBeenCalledWith(
        expect.objectContaining({ text: 'Test prompt text' }),
        expect.anything(),
      );
      expect(newConversation).not.toHaveBeenCalled();
      expect(mockSetPendingPromptSubmission).not.toHaveBeenCalled();
    });

    it('queues pending submission and calls newConversation when on an existing conversation', () => {
      mockUseRecoilValue.mockReturnValue(true);
      mockUseChatContext.mockReturnValue({
        ask,
        index: 0,
        getMessages,
        setMessages,
        conversation: { conversationId: 'existing-id' },
        isSubmitting: false,
        newConversation,
        setConversation,
      });

      const { result } = renderHook(() => useSubmitMessage());

      act(() => {
        result.current.submitPrompt('Test prompt text');
      });

      expect(mockSetPendingPromptSubmission).toHaveBeenCalledWith({
        text: 'Test prompt text',
        conversationOverrides: undefined,
      });
      expect(mockQueryClient.removeQueries).toHaveBeenCalled();
      expect(newConversation).toHaveBeenCalledWith({ template: {} });
      expect(ask).not.toHaveBeenCalled();
    });

    it('handles Japanese learning prompt profile and passes overrides', () => {
      mockUseRecoilValue.mockReturnValue(true);
      mockUseChatContext.mockReturnValue({
        ask,
        index: 0,
        getMessages,
        setMessages,
        conversation: { conversationId: 'existing-id' },
        isSubmitting: false,
        newConversation,
        setConversation,
      });

      const japaneseLearning = {
        enabled: true,
        learnerLevel: 'N3',
        scenario: 'restaurant',
      };
      const expectedJapaneseLearning = {
        enabled: true,
        advisorEnabled: true,
        learnerLevel: 'N3',
        partnerRole: '',
        targetRegister: 'auto',
        scenario: 'restaurant',
      };
      const group = {
        name: 'Japanese Practice',
        productionPrompt: { prompt: 'Order food' },
        command: 'order',
        japaneseLearning,
      };

      const { result } = renderHook(() => useSubmitMessage());

      act(() => {
        result.current.submitPrompt('Order food', group as any);
      });

      expect(mockSetPendingPromptSubmission).toHaveBeenCalledWith({
        text: 'Order food',
        conversationOverrides: { japaneseLearning: expectedJapaneseLearning },
      });
      expect(newConversation).toHaveBeenCalledWith({
        template: { japaneseLearning: expectedJapaneseLearning },
      });
    });
  });
});
