import { webFrame } from 'electron';

import { t } from '@/i18n';
import { createPlugin } from '@/utils';

import { installPreferSong } from './injectors/inject';

export default createPlugin({
  name: () => t('plugins.prefer-song.name'),
  description: () => t('plugins.prefer-song.description'),
  config: { enabled: false },
  preload: {
    async start() {
      await webFrame.executeJavaScript(
        `(${installPreferSong.toString()})(); 0`,
      );
    },
    async stop() {
      await webFrame.executeJavaScript(
        `(${installPreferSong.toString()})(false); 0`,
      );
    },
  },
});
