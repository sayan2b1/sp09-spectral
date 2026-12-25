import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App.jsx';
import './index.css';

class ErrorBoundary extends React.Component {
    constructor(props) {
        super(props);
        this.state = { hasError: false, message: '' };
    }
    static getDerivedStateFromError(error) {
        return { hasError: true, message: error?.message || 'Unexpected rendering error.' };
    }
    render() {
        if (this.state.hasError) {
            return (
                <div style={{ padding: 24, fontFamily: 'system-ui, sans-serif', color: '#f9fafb', background: '#090d16', minHeight: '100vh' }}>
                    <h2 style={{ marginBottom: 8 }}>Something went wrong while processing the signal</h2>
                    <p style={{ color: '#9ca3af', marginBottom: 16 }}>{this.state.message}</p>
                    <button
                        type="button"
                        onClick={() => window.location.reload()}
                        style={{ padding: '8px 16px', background: '#3b82f6', color: '#fff', border: 'none', borderRadius: 6, cursor: 'pointer' }}
                    >
                        Reload Workbench
                    </button>
                </div>
            );
        }
        return this.props.children;
    }
}

ReactDOM.createRoot(document.getElementById('root')).render(
    <React.StrictMode>
        <ErrorBoundary>
            <App />
        </ErrorBoundary>
    </React.StrictMode>
);