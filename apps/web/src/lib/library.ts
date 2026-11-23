import {
  libraryItemSchema,
  libraryListResponseSchema,
  libraryTagCountSchema,
  type LibraryCreateBody,
  type LibraryItem,
  type LibraryKind,
  type LibraryListQuery,
  type LibraryListResponse,
  type LibraryTagCount,
  type LibraryUpdateBody,
} from '@replan/shared';
import { z } from 'zod';
import { api } from './api';

export const LIBRARY_KEY = ['library'] as const;

export const KIND_LABELS: Record<LibraryKind, { one: string; many: string }> = {
  exercise: { one: 'Exercise', many: 'Exercises' },
  product: { one: 'Product', many: 'Products' },
  staple: { one: 'Staple', many: 'Staples' },
};

export async function listLibrary(query: LibraryListQuery): Promise<LibraryListResponse> {
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(query)) {
    if (v !== undefined && v !== '') params.set(k, String(v));
  }
  return libraryListResponseSchema.parse(await api(`/api/library?${params}`));
}

export async function libraryTags(kind?: LibraryKind): Promise<LibraryTagCount[]> {
  return z
    .array(libraryTagCountSchema)
    .parse(await api(`/api/library/tags${kind ? `?kind=${kind}` : ''}`));
}

export const getLibraryItem = async (id: string): Promise<LibraryItem> =>
  libraryItemSchema.parse(await api(`/api/library/${id}`));

export const createLibraryItem = async (body: LibraryCreateBody): Promise<LibraryItem> =>
  libraryItemSchema.parse(await api('/api/library', { body }));

export const updateLibraryItem = async (
  id: string,
  body: LibraryUpdateBody,
): Promise<LibraryItem> =>
  libraryItemSchema.parse(await api(`/api/library/${id}`, { method: 'PATCH', body }));

export const setLibraryArchived = async (id: string, archived: boolean): Promise<LibraryItem> =>
  libraryItemSchema.parse(
    await api(`/api/library/${id}/${archived ? 'archive' : 'unarchive'}`, { method: 'POST' }),
  );

export const mergeLibraryItems = async (sourceId: string, targetId: string): Promise<LibraryItem> =>
  libraryItemSchema.parse(await api('/api/library/merge', { body: { sourceId, targetId } }));

/** "a, b ,c" → ["a", "b", "c"]. */
export function splitList(text: string): string[] {
  return text
    .split(/[,;\n]/)
    .map((s) => s.trim())
    .filter((s) => s !== '');
}
