import React, { useEffect, useRef } from 'react';
import { File, Paths } from 'expo-file-system';
import * as Sharing from 'expo-sharing';
import {
  ExportData,
  type ExportOrigins,
  type MemberDataExport,
} from '../../../../packages/member-ui/export';
import { memberControls } from '../../MemberControls';

/** Native Download my data control: writes a temporary JSON file, shares it, then deletes it. */
export function ExportMyData({
  origins,
  access,
  current,
  sessionKey,
}: {
  origins: ExportOrigins;
  access(signal?: AbortSignal): Promise<string>;
  current?(): boolean;
  sessionKey?: string | number;
}) {
  const files = useRef(new Set<File>());

  useEffect(() => {
    return () => {
      for (const file of files.current) {
        try {
          if (file.exists) file.delete();
        } catch {
          /* Ignore cleanup errors after unmount. */
        }
      }

      files.current.clear();
    };
  }, [sessionKey]);

  /** Write the export to cache, open the share sheet, and remove the cache file afterwards. */
  async function save(data: MemberDataExport, fileName: string, signal: AbortSignal) {
    const file = new File(Paths.cache, fileName);
    files.current.add(file);

    try {
      if (!(await Sharing.isAvailableAsync())) {
        throw new Error('Sharing is unavailable on this device.');
      }

      if (file.exists) file.delete();
      file.create();
      file.write(JSON.stringify(data, null, 2));

      if (signal.aborted) return;

      await Sharing.shareAsync(file.uri, {
        mimeType: 'application/json',
        dialogTitle: 'Save or share my data',
      });
    } finally {
      files.current.delete(file);

      try {
        if (file.exists) file.delete();
      } catch {
        /* File may already be removed after unmount or sign-out. */
      }
    }
  }

  return (
    <ExportData
      {...memberControls}
      platform="mobile"
      origins={origins}
      access={access}
      current={current}
      sessionKey={sessionKey}
      save={save}
    />
  );
}
