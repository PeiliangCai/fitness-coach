import { createApp } from 'vue'
import App from './App.vue'
import { startBrandLaunch } from './launch/start'
import './ui/styles.css'

createApp(App).mount('#app')
startBrandLaunch()
