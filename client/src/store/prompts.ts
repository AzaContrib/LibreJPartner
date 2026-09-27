import { atom } from 'recoil';
import { atom as jotaiAtom } from 'jotai';
import type { TConversation } from 'librechat-data-provider';
import { atomWithLocalStorage } from '~/store/utils';
import { PromptsEditorMode } from '~/common';

export type TPendingPromptSubmission = {
  text: string;
  conversationOverrides?: Partial<TConversation>;
};

export const pendingPromptSubmissionAtom = jotaiAtom<TPendingPromptSubmission | null>(null);

// Static atoms without localStorage
const staticAtoms = {
  // `name` filter
  promptsName: atom<string>({ key: 'promptsName', default: '' }),
  // `category` filter
  promptsCategory: atom<string>({ key: 'promptsCategory', default: '' }),
  // `pageNumber` filter
  promptsPageNumber: atom<number>({ key: 'promptsPageNumber', default: 1 }),
  // `pageSize` filter
  promptsPageSize: atom<number>({ key: 'promptsPageSize', default: 10 }),
};

// Atoms with localStorage
const localStorageAtoms = {
  autoSendPrompts: atomWithLocalStorage('autoSendPrompts', true),
  alwaysMakeProd: atomWithLocalStorage('alwaysMakeProd', true),
  // Editor mode
  promptsEditorMode: atomWithLocalStorage<PromptsEditorMode>(
    'promptsEditorMode',
    PromptsEditorMode.SIMPLE,
  ),
};

export default { ...staticAtoms, ...localStorageAtoms };
