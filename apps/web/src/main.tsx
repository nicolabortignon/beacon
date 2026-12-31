import '@react-spectrum/s2/page.css';
import './styles/global.css';
import {RouterProvider} from '@tanstack/react-router';
import {StrictMode} from 'react';
import {createRoot} from 'react-dom/client';
import {createQueryClient} from './lib/queryClient';
import {createAppRouter} from './router';

const queryClient = createQueryClient();
const router = createAppRouter({queryClient});

const container = document.getElementById('root');
if (!container) throw new Error('Beacon: missing #root element in index.html');

createRoot(container).render(
  <StrictMode>
    <RouterProvider router={router} />
  </StrictMode>
);
