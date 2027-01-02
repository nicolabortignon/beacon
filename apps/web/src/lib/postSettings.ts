import type {PostSetting, PostSettings} from '@beacon/core';
import {api, contractData} from './api';

/**
 * Saving, following and muting posts (Alpheratz), typed from the server's OpenAPI contract
 * (@beacon/api). Each request turns one setting on (`PUT`) or off (`DELETE`) and answers with all
 * three as they are afterwards, which can differ from a guess: following a muted post unmutes it,
 * and unmuting follows again what the reader wrote or commented on. Writes carry the CSRF header
 * (see lib/api.ts). Saved posts are listed by `postsApi.saved` (lib/posts.ts), as a feed.
 */
export const postSettingsApi = {
  set(postId: string, setting: PostSetting, on: boolean): Promise<PostSettings> {
    const params = {params: {path: {id: postId}}};
    switch (setting) {
      case 'saved':
        return contractData(
          on
            ? api.PUT('/api/v1/posts/{id}/save', params)
            : api.DELETE('/api/v1/posts/{id}/save', params)
        );
      case 'following':
        return contractData(
          on
            ? api.PUT('/api/v1/posts/{id}/follow', params)
            : api.DELETE('/api/v1/posts/{id}/follow', params)
        );
      case 'muted':
        return contractData(
          on
            ? api.PUT('/api/v1/posts/{id}/mute', params)
            : api.DELETE('/api/v1/posts/{id}/mute', params)
        );
    }
  }
};
