import type { Locator, Page } from '@playwright/test';

export function signIn(
  page: Page,
  base: string,
  email: string,
  password: string,
  entry?: string,
  destination?: RegExp,
): Promise<void>;

export function waitForApplication(base: string): Promise<void>;

export function submitMutation(
  page: Page,
  control: Locator,
  matches: (url: string) => boolean,
  status?: number,
): Promise<void>;

export function submitChat(page: Page, chat: Locator, text: string, enter?: boolean): Promise<void>;
