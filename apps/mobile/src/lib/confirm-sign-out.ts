import { Alert } from 'react-native';

import { countUnsent } from './wipe';

/**
 * Signing out deletes everything kept on the phone, including anything not
 * yet sent: say so first when there is something.
 */
export async function confirmSignOut(userId: string, signOut: () => void) {
  const unsent = await countUnsent(userId).catch(() => 0);
  Alert.alert(
    'Sign out?',
    unsent > 0
      ? `${unsent} item${unsent === 1 ? ' has' : 's have'} not been sent yet (no connection). Signing out deletes ${unsent === 1 ? 'it' : 'them'} from this phone. Sign out only if you are sure.`
      : 'Your drafts and downloaded files are removed from this phone.',
    [
      { text: 'Cancel', style: 'cancel' },
      {
        text: unsent > 0 ? 'Delete and sign out' : 'Sign out',
        style: 'destructive',
        onPress: signOut,
      },
    ],
  );
}
