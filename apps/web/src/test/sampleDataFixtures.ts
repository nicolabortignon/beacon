import type {
  SampleDataCounts,
  SampleDataSize,
  SampleDataStatus,
  SampleDataStep
} from '@beacon/core';

// Sample data statuses as the server reports them, one per state.

export const noSampleData: SampleDataStatus = {
  state: 'none',
  people: null,
  progress: null,
  step: null,
  counts: null,
  message: null,
  startedAt: null,
  finishedAt: null,
  canAdd: true,
  canRemove: false
};

export function addingSampleData(
  progress: number,
  step: SampleDataStep,
  people: SampleDataSize = 300
): SampleDataStatus {
  return {
    ...noSampleData,
    state: 'adding',
    people,
    progress,
    step,
    startedAt: '2027-01-01T09:00:00Z',
    canAdd: false
  };
}

export const sampleDataCounts: SampleDataCounts = {
  people: 3000,
  groups: 24,
  posts: 1512,
  polls: 61,
  comments: 9874,
  reactions: 23456,
  votes: 4321,
  views: 123456,
  conversations: 2345,
  messages: 17890
};

export const readySampleData: SampleDataStatus = {
  ...noSampleData,
  state: 'ready',
  people: 3000,
  counts: sampleDataCounts,
  startedAt: '2027-01-01T09:00:00Z',
  finishedAt: '2027-01-01T09:01:30Z',
  canAdd: false,
  canRemove: true
};

export function removingSampleData(progress: number): SampleDataStatus {
  return {
    ...noSampleData,
    state: 'removing',
    progress,
    startedAt: '2027-01-02T10:00:00Z',
    canAdd: false
  };
}

export const SAMPLE_DATA_FAILURE =
  'The server stopped before sample data was added. Remove it and try again.';

export const failedSampleData: SampleDataStatus = {
  ...noSampleData,
  state: 'failed',
  people: 300,
  message: SAMPLE_DATA_FAILURE,
  startedAt: '2027-01-01T09:00:00Z',
  finishedAt: '2027-01-01T09:00:20Z',
  canAdd: false,
  canRemove: true
};
