import '@fontsource-variable/geist';
import '@fontsource-variable/geist-mono';
import './styles.css';
import './compact.css';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { start } from './store';

createRoot(document.getElementById('root')!).render(<App />);
void start();
