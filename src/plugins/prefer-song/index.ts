import { webFrame } from 'electron';

import { t } from '@/i18n';
import { createPlugin } from '@/utils';

import { installPreferSong } from './injectors/inject';
import style from './style.css?inline';

export default createPlugin({
  name: () => t('plugins.prefer-song.name'),
  description: () => t('plugins.prefer-song.description'),
  config: { enabled: false },
  stylesheets: [style],
  // The renderer registry requires an entry to load the stylesheet.
  renderer: {},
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
