import {describe, expect, it, vi} from 'vitest';
import {createQueryClient} from './queryClient';
import {sendAsMutation} from './sendAsMutation';

const settle = () => new Promise(resolve => setTimeout(resolve, 10));

describe('sendAsMutation', () => {
  it('answers as the request does, and keeps nothing of it once it has', async () => {
    const queryClient = createQueryClient();

    await expect(sendAsMutation(queryClient, async () => ({body: 'secret comment text'}))).resolves.toEqual({
      body: 'secret comment text'
    });
    await expect(
      sendAsMutation(queryClient, () => Promise.reject(new TypeError('Failed to fetch')))
    ).rejects.toThrow('Failed to fetch');
    await settle();

    expect(queryClient.getMutationCache().getAll()).toEqual([]);
  });

  it('lets the query client see its failures, as a mutation’s', async () => {
    const queryClient = createQueryClient();
    const failed = vi.fn();
    queryClient.getMutationCache().subscribe(event => {
      if (event.type === 'updated' && event.action.type === 'error') failed(event.action.error);
    });
    const refusal = new Error('refused');

    await expect(sendAsMutation(queryClient, () => Promise.reject(refusal))).rejects.toBe(refusal);

    expect(failed).toHaveBeenCalledWith(refusal);
  });
});
