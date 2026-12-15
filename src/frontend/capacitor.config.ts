import type { CapacitorConfig } from '@capacitor/cli';
import { appName, brandPalette } from './src/core/brand';

const config: CapacitorConfig = {
  appId: 'app.fitnesscoach.mobile',
  appName,
  webDir: 'dist',
  backgroundColor: brandPalette.graphite,
  android: { loggingBehavior: 'none' },
  ios: { loggingBehavior: 'none' },
  plugins: {
    LocalNotifications: { smallIcon: 'ic_stat_training', iconColor: brandPalette.orange },
    SystemBars: { style: 'DARK', initialViewportFitValueHint: 'cover' },
  },
};

export default config;
