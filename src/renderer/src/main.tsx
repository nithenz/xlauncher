import '@fontsource-variable/geist';
import '@fontsource-variable/geist-mono';
import './styles.css';
import './compact.css';
import { QueryClientProvider } from '@tanstack/react-query';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { cache } from './cache';
import { start } from './store';

createRoot(document.getElementById('root')!).render(<QueryClientProvider client={cache}><App /></QueryClientProvider>);
void start();
