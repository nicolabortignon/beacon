// This app and device, as described to the server (see devices.ts for the format).

import Constants from 'expo-constants';
import { Platform } from 'react-native';
import { mobileUserAgent, type AppDevice } from './devices';

function currentDevice(): AppDevice {
  const appVersion = Constants.expoConfig?.version ?? '0';
  if (Platform.OS === 'android') {
    return { appVersion, os: 'Android', osVersion: Platform.constants.Release, model: Platform.constants.Model };
  }
  if (Platform.OS === 'ios') {
    return { appVersion, os: 'iOS', osVersion: String(Platform.Version), model: Platform.constants.interfaceIdiom === 'pad' ? 'iPad' : 'iPhone' };
  }
  return { appVersion, os: 'iOS', osVersion: String(Platform.Version), model: 'Unknown device' };
}

/** Sent with every API request, so the person's list of signed-in devices names this one. */
export const USER_AGENT: string = mobileUserAgent(currentDevice());
