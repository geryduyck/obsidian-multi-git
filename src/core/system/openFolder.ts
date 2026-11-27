import { execFile } from 'node:child_process';

export interface FileManagerCommand {
  command: string;
  args: string[];
}

/** The program that shows a folder in the system file manager. */
export function fileManagerCommand(platform: NodeJS.Platform, folder: string): FileManagerCommand {
  if (platform === 'darwin') return { command: 'open', args: [folder] };
  if (platform === 'win32') return { command: 'explorer.exe', args: [folder] };
  return { command: 'xdg-open', args: [folder] };
}

/** Opens an absolute folder path in Finder, Explorer or the default file manager. Arguments are passed as an array, never through a shell. */
export function openInFileManager(folder: string, platform: NodeJS.Platform = process.platform): Promise<void> {
  const { command, args } = fileManagerCommand(platform, folder);
  return new Promise<void>((resolve, reject) => {
    execFile(command, args, { windowsHide: true }, (error) => {
      // Explorer reports exit code 1 even when it opened the folder.
      if (error && !(platform === 'win32' && 'code' in error && error.code === 1)) reject(new Error(error.message, { cause: error }));
      else resolve();
    });
  });
}
