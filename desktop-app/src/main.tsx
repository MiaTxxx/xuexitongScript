import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { ErrorBoundary } from './components/ErrorBoundary';
import { ExamCompanionPage } from './pages/ExamCompanionPage';
import './styles/fluent.css';

const isExamCompanion = window.location.hash.startsWith('#/exam-companion');

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary>
      {isExamCompanion ? <ExamCompanionPage /> : <App />}
    </ErrorBoundary>
  </StrictMode>,
);
