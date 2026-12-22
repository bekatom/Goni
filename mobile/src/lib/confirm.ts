import * as Auth from "expo-local-authentication";

/** Asks for Face ID (or the passcode). A phone without a passcode has nothing to ask for. */
export async function confirmMe(promptMessage: string): Promise<boolean> {
  // For the simulator; `__DEV__` is always false in a release build.
  if (__DEV__) return true;
  if ((await Auth.getEnrolledLevelAsync()) === Auth.SecurityLevel.NONE) return true;
  return (await Auth.authenticateAsync({ promptMessage })).success;
}
