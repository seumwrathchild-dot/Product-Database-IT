/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { FirebaseWorkspaceShell } from "../app/firebase-provider";
import { FirestoreErrorBoundary } from "../app/firestore-error-boundary";
import { OfflineIndicator } from "../app/pwa-controls";

export default function App() {
  return (
    <FirestoreErrorBoundary>
      <FirebaseWorkspaceShell />
      <OfflineIndicator />
    </FirestoreErrorBoundary>
  );
}
