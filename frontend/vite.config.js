import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// En `npm run dev`, /api va al admin-api local (en Docker lo hace nginx).
export default defineConfig({ plugins: [react()], server: { proxy: { '/api': 'http://localhost:4000' } } });
