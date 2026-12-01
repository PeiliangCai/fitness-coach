import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'app.fitnesscoach.mobile',
  appName: '训练搭档',
  webDir: 'dist',
  backgroundColor: '#0b2018',
  plugins: {
    LocalNotifications: { smallIcon: 'ic_stat_training' },
    SystemBars: { style: 'DARK', initialViewportFitValueHint: 'cover' },
  },
};

export default config;
