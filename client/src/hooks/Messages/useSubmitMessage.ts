import { useCallback } from 'react';
import { useSetAtom } from 'jotai';
import { useQueryClient } from '@tanstack/react-query';
import { useRecoilValue, useSetRecoilState } from 'recoil';
import { Constants, replaceSpecialVars } from 'librechat-data-provider';
import type {
  TConversation,
  TMessage,
  TPromptGroup,
  TJapaneseLearningProfile,
} from 'librechat-data-provider';
import { useChatContext, useChatFormContext, useAddedChatContext } from '~/Providers';
import useSetIndexOptions from '~/hooks/Conversations/useSetIndexOptions';
import { useGetLatestMessage } from '~/hooks/Messages/useLatestMessage';
import { pendingPromptSubmissionAtom } from '~/store/prompts';
import { useAuthContext } from '~/hooks/AuthContext';
import { clearMessagesCache } from '~/utils';
import { mainTextareaId } from '~/common';
import store from '~/store';

type SubmitMessageData = {
  text: string;
  overrideFiles?: TMessage['files'];
  overrideQuotes?: string[];
  overrideManualSkills?: string[];
  overrideClientRequestId?: string;
  overrideRecoverySteerId?: string;
  overrideExpectedPredecessorCreatedAt?: number;
  overrideQueuedMessageOrigin?: unknown;
  conversationOverrides?: Partial<TConversation>;
};

function getPromptJapaneseLearningProfile(
  group?: TPromptGroup | null,
): TJapaneseLearningProfile | undefined {
  if (group?.japaneseLearning?.enabled !== true) {
    return undefined;
  }

  return {
    enabled: true,
    advisorEnabled: true,
    learnerLevel: 'N5',
    partnerRole: '',
    targetRegister: 'auto',
    ...group.japaneseLearning,
  };
}

export default function useSubmitMessage() {
  const queryClient = useQueryClient();
  const { user } = useAuthContext();
  const methods = useChatFormContext();
  const { conversation: addedConvo } = useAddedChatContext();
  const { ask, index, getMessages, setMessages, conversation, isSubmitting, newConversation } =
    useChatContext();
  const getLatestMessage = useGetLatestMessage(index);
  const { setOption } = useSetIndexOptions();

  const autoSendPrompts = useRecoilValue(store.autoSendPrompts);
  const setActivePrompt = useSetRecoilState(store.activePromptByIndex(index));
  const setPendingPromptSubmission = useSetAtom(pendingPromptSubmissionAtom);

  const submitMessage = useCallback(
    (data?: SubmitMessageData) => {
      if (!data) {
        return console.warn('No data provided to submitMessage');
      }
      const latestMessage = getLatestMessage?.();
      const rootMessages = getMessages?.();
      const isLatestInRootMessages = rootMessages?.some(
        (message) => message.messageId === latestMessage?.messageId,
      );
      if (!isLatestInRootMessages && latestMessage && setMessages) {
        setMessages([...(rootMessages || []), latestMessage]);
      }

      const submitted = ask(
        {
          text: data.text,
          ...(data.overrideRecoverySteerId != null && {
            overrideUserMessageId: data.overrideRecoverySteerId,
          }),
        },
        {
          addedConvo: addedConvo ?? undefined,
          // Queued during-run messages carry their own consumed attachments,
          // quote chips, and manual skill picks (undefined = drain composer).
          overrideFiles: data.overrideFiles,
          overrideQuotes: data.overrideQuotes,
          overrideManualSkills: data.overrideManualSkills,
          overrideClientRequestId: data.overrideClientRequestId,
          overrideRecoverySteerId: data.overrideRecoverySteerId,
          overrideExpectedPredecessorCreatedAt: data.overrideExpectedPredecessorCreatedAt,
          overrideQueuedMessageOrigin: data.overrideQueuedMessageOrigin,
          conversationOverrides: data.conversationOverrides,
        },
      );
      if (submitted === false) {
        return false;
      }
      methods.reset();
    },
    [ask, methods, addedConvo, setMessages, getMessages, getLatestMessage],
  );

  const submitPrompt = useCallback(
    (text: string, group?: TPromptGroup | null, options?: { newConversation?: boolean }) => {
      const parsedText = replaceSpecialVars({ text, user });
      const japaneseLearning = getPromptJapaneseLearningProfile(group);
      if (japaneseLearning) {
        setOption('japaneseLearning')(japaneseLearning);
      }
      if (!autoSendPrompts) {
        const textarea = document.getElementById(mainTextareaId) as HTMLTextAreaElement | null;
        const currentText = textarea?.value ?? methods.getValues('text');
        const newText = currentText.trim().length > 1 ? `\n${parsedText}` : parsedText;
        setActivePrompt(newText);
        return;
      }

      const conversationOverrides = japaneseLearning ? { japaneseLearning } : undefined;

      if (options?.newConversation === false) {
        submitMessage({
          text: parsedText,
          conversationOverrides,
        });
        return;
      }

      const isCleanNewConvo =
        conversation?.conversationId === Constants.NEW_CONVO &&
        !isSubmitting &&
        !(getMessages ? getMessages(Constants.NEW_CONVO) : [])?.length;

      if (isCleanNewConvo) {
        submitMessage({
          text: parsedText,
          conversationOverrides,
        });
        return;
      }

      setPendingPromptSubmission({
        text: parsedText,
        conversationOverrides,
      });
      if (queryClient) {
        clearMessagesCache(queryClient, conversation?.conversationId);
      }
      newConversation?.({
        template: japaneseLearning ? { japaneseLearning } : {},
      });
    },
    [
      autoSendPrompts,
      user,
      setOption,
      methods,
      setActivePrompt,
      conversation?.conversationId,
      isSubmitting,
      getMessages,
      submitMessage,
      setPendingPromptSubmission,
      queryClient,
      newConversation,
    ],
  );

  return { submitMessage, submitPrompt };
}
