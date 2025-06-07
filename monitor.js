class WebSimMonitor {
    constructor() {
        this.iframe = document.getElementById('websimFrame');
        this.fullscreenOverlay = document.getElementById('fullscreenOverlay');
        this.fullscreenFrame = document.getElementById('fullscreenFrame');
        this.statusDot = document.getElementById('statusDot');
        this.statusText = document.getElementById('statusText');
        this.overlay = document.getElementById('iframeOverlay');
        
        this.logs = {
            network: document.getElementById('networkLog'),
            messages: document.getElementById('messageLog'),
            events: document.getElementById('eventLog'),
            console: document.getElementById('consoleLog')
        };
        
        this.stats = {
            requestCount: 0,
            messageCount: 0,
            eventCount: 0,
            dataTransferred: 0
        };
        
        this.isPaused = false;
        this.isCapturing = false;
        
        this.init();
    }
    
    init() {
        this.setupEventListeners();
        this.setupNetworkMonitoring();
        this.setupMessageInterception();
        this.setupIframeMonitoring();
        this.updateStatus('Monitoring initialized', 'connected');
    }
    
    setupEventListeners() {
        // Tab switching
        document.querySelectorAll('.tab').forEach(tab => {
            tab.addEventListener('click', () => this.switchTab(tab.dataset.tab));
        });
        
        // Control buttons
        document.getElementById('clearBtn').addEventListener('click', () => this.clearLogs());
        document.getElementById('pauseBtn').addEventListener('click', () => this.togglePause());
        document.getElementById('captureBtn').addEventListener('click', () => this.toggleCapture());
        
        // Iframe load event
        this.iframe.addEventListener('load', () => {
            this.overlay.classList.add('hidden');
            this.updateStatus('WebSim loaded successfully', 'connected');
            this.logEvent('Frame loaded', 'WebSim iframe loaded successfully');
        });
        
        this.iframe.addEventListener('error', () => {
            this.updateStatus('Failed to load WebSim', 'error');
            this.logEvent('Frame error', 'Failed to load WebSim iframe', 'error');
        });
        
        // Fullscreen controls
        document.getElementById('fullscreenBtn').addEventListener('click', () => this.enterFullscreen());
        document.getElementById('exitFullscreenBtn').addEventListener('click', () => this.exitFullscreen());
        
        // ESC key to exit fullscreen
        document.addEventListener('keydown', (e) => {
            if (e.key === 'Escape' && this.fullscreenOverlay.classList.contains('active')) {
                this.exitFullscreen();
            }
        });
    }
    
    setupNetworkMonitoring() {
        // Override fetch to monitor API calls
        const originalFetch = window.fetch;
        window.fetch = async (...args) => {
            if (this.isPaused) return originalFetch(...args);
            
            const startTime = Date.now();
            const url = args[0];
            const options = args[1] || {};
            const method = options.method || 'GET';
            
            try {
                const response = await originalFetch(...args);
                const endTime = Date.now();
                const duration = endTime - startTime;
                
                // Estimate data size
                const contentLength = response.headers.get('content-length');
                const size = contentLength ? parseInt(contentLength) : 0;
                this.stats.dataTransferred += size;
                
                this.logNetworkRequest({
                    method,
                    url,
                    status: response.status,
                    duration,
                    size,
                    type: 'fetch'
                });
                
                // Try to capture streaming responses
                if (response.body && response.body.getReader) {
                    this.monitorStreamingResponse(response.clone(), url);
                }
                
                return response;
            } catch (error) {
                this.logNetworkRequest({
                    method,
                    url,
                    status: 'ERROR',
                    duration: Date.now() - startTime,
                    error: error.message,
                    type: 'fetch'
                });
                throw error;
            }
        };
        
        // Monitor WebSocket connections
        const originalWebSocket = window.WebSocket;
        window.WebSocket = class extends WebSocket {
            constructor(url, protocols) {
                super(url, protocols);
                this.monitoredUrl = url;
                this.setupWebSocketMonitoring();
            }
            
            setupWebSocketMonitoring() {
                this.addEventListener('open', () => {
                    this.parent.logNetworkRequest({
                        method: 'CONNECT',
                        url: this.monitoredUrl,
                        status: 'OPEN',
                        type: 'websocket'
                    });
                });
                
                this.addEventListener('message', (event) => {
                    this.parent.logNetworkRequest({
                        method: 'MESSAGE',
                        url: this.monitoredUrl,
                        status: 'RECEIVED',
                        data: this.parent.truncateData(event.data),
                        type: 'websocket'
                    });
                });
                
                this.addEventListener('close', () => {
                    this.parent.logNetworkRequest({
                        method: 'DISCONNECT',
                        url: this.monitoredUrl,
                        status: 'CLOSED',
                        type: 'websocket'
                    });
                });
            }
        };
        WebSocket.prototype.parent = this;
    }
    
    setupMessageInterception() {
        // Listen for postMessage events
        window.addEventListener('message', (event) => {
            if (this.isPaused) return;
            
            this.logMessage({
                origin: event.origin,
                data: this.truncateData(event.data),
                source: event.source === this.iframe.contentWindow ? 'iframe' : 'parent',
                timestamp: new Date().toISOString()
            });
        });
        
        // Override postMessage to catch outgoing messages
        const originalPostMessage = window.postMessage;
        window.postMessage = function(message, targetOrigin, transfer) {
            if (!this.isPaused) {
                this.logMessage({
                    origin: targetOrigin || '*',
                    data: this.truncateData(message),
                    source: 'outgoing',
                    timestamp: new Date().toISOString()
                });
            }
            return originalPostMessage.call(this, message, targetOrigin, transfer);
        }.bind(this);
    }
    
    setupIframeMonitoring() {
        // Try to access iframe content (will be limited by CORS)
        this.iframe.addEventListener('load', () => {
            try {
                if (this.iframe.contentWindow) {
                    this.monitorIframeContent();
                }
            } catch (error) {
                this.logEvent('Security restriction', 'Cannot access iframe content due to CORS policy');
            }
        });
    }
    
    monitorIframeContent() {
        try {
            const iframeWindow = this.iframe.contentWindow;
            const iframeDocument = this.iframe.contentDocument;
            
            if (iframeDocument) {
                // Monitor DOM mutations
                const observer = new MutationObserver((mutations) => {
                    if (this.isPaused) return;
                    
                    mutations.forEach((mutation) => {
                        if (mutation.type === 'childList' && mutation.addedNodes.length > 0) {
                            this.logEvent('DOM mutation', `${mutation.addedNodes.length} nodes added`);
                        }
                    });
                });
                
                observer.observe(iframeDocument.body, {
                    childList: true,
                    subtree: true
                });
                
                // Monitor console output
                this.interceptIframeConsole(iframeWindow);
            }
        } catch (error) {
            this.logEvent('Monitor error', `Cannot monitor iframe: ${error.message}`, 'error');
        }
    }
    
    interceptIframeConsole(iframeWindow) {
        if (!iframeWindow.console) return;
        
        const originalLog = iframeWindow.console.log;
        const originalError = iframeWindow.console.error;
        const originalWarn = iframeWindow.console.warn;
        
        iframeWindow.console.log = (...args) => {
            this.logConsole('log', args.join(' '));
            return originalLog.apply(iframeWindow.console, args);
        };
        
        iframeWindow.console.error = (...args) => {
            this.logConsole('error', args.join(' '));
            return originalError.apply(iframeWindow.console, args);
        };
        
        iframeWindow.console.warn = (...args) => {
            this.logConsole('warn', args.join(' '));
            return originalWarn.apply(iframeWindow.console, args);
        };
    }
    
    async monitorStreamingResponse(response, url) {
        try {
            const reader = response.body.getReader();
            const decoder = new TextDecoder();
            
            while (true) {
                const { done, value } = await reader.read();
                if (done) break;
                
                const chunk = decoder.decode(value, { stream: true });
                if (chunk.trim()) {
                    this.logNetworkRequest({
                        method: 'STREAM',
                        url,
                        status: 'CHUNK',
                        data: this.truncateData(chunk),
                        size: value.length,
                        type: 'stream'
                    });
                    
                    this.stats.dataTransferred += value.length;
                }
            }
        } catch (error) {
            this.logNetworkRequest({
                method: 'STREAM',
                url,
                status: 'ERROR',
                error: error.message,
                type: 'stream'
            });
        }
    }
    
    logNetworkRequest(request) {
        if (this.isPaused) return;
        
        this.stats.requestCount++;
        this.updateStats();
        
        const entry = document.createElement('div');
        entry.className = `log-entry ${request.status >= 400 ? 'error' : request.status >= 300 ? 'warning' : 'success'}`;
        
        const timestamp = new Date().toLocaleTimeString();
        const methodClass = request.method ? request.method.toLowerCase() : 'unknown';
        const statusClass = `status-${Math.floor(request.status / 100) * 100}`;
        
        entry.innerHTML = `
            <div class="log-timestamp">${timestamp}</div>
            <span class="log-method ${methodClass}">${request.method}</span>
            <a href="${request.url}" class="log-url" target="_blank">${this.truncateUrl(request.url)}</a>
            ${request.status !== 'ERROR' ? `<span class="log-status ${statusClass}">${request.status}</span>` : ''}
            ${request.duration ? `<span style="color: #ffa726; margin-left: 0.5rem;">${request.duration}ms</span>` : ''}
            ${request.size ? `<span style="color: #51cf66; margin-left: 0.5rem;">${this.formatBytes(request.size)}</span>` : ''}
            ${request.data ? `<pre style="margin-top: 0.5rem; color: #a0a0a0; white-space: pre-wrap;">${request.data}</pre>` : ''}
            ${request.error ? `<pre style="margin-top: 0.5rem; color: #ff6b6b; white-space: pre-wrap;">Error: ${request.error}</pre>` : ''}
        `;
        
        this.logs.network.appendChild(entry);
        this.scrollToBottom(this.logs.network);
    }
    
    logMessage(message) {
        if (this.isPaused) return;
        
        this.stats.messageCount++;
        this.updateStats();
        
        const entry = document.createElement('div');
        entry.className = 'log-entry';
        
        const timestamp = new Date().toLocaleTimeString();
        
        entry.innerHTML = `
            <div class="log-timestamp">${timestamp}</div>
            <strong>Origin:</strong> ${message.origin}<br>
            <strong>Source:</strong> ${message.source}<br>
            <strong>Data:</strong>
            <pre style="margin-top: 0.5rem; color: #a0a0a0; white-space: pre-wrap;">${message.data}</pre>
        `;
        
        this.logs.messages.appendChild(entry);
        this.scrollToBottom(this.logs.messages);
    }
    
    logEvent(type, details, level = 'info') {
        if (this.isPaused) return;
        
        this.stats.eventCount++;
        this.updateStats();
        
        const entry = document.createElement('div');
        entry.className = `log-entry ${level}`;
        
        const timestamp = new Date().toLocaleTimeString();
        
        entry.innerHTML = `
            <div class="log-timestamp">${timestamp}</div>
            <strong>${type}:</strong> ${details}
        `;
        
        this.logs.events.appendChild(entry);
        this.scrollToBottom(this.logs.events);
    }
    
    logConsole(level, message) {
        if (this.isPaused) return;
        
        const entry = document.createElement('div');
        entry.className = `log-entry ${level}`;
        
        const timestamp = new Date().toLocaleTimeString();
        
        entry.innerHTML = `
            <div class="log-timestamp">${timestamp}</div>
            <strong>[${level.toUpperCase()}]:</strong>
            <pre style="margin-top: 0.5rem; color: #a0a0a0; white-space: pre-wrap;">${message}</pre>
        `;
        
        this.logs.console.appendChild(entry);
        this.scrollToBottom(this.logs.console);
    }
    
    switchTab(tabName) {
        document.querySelectorAll('.tab').forEach(tab => tab.classList.remove('active'));
        document.querySelectorAll('.tab-content').forEach(content => content.classList.remove('active'));
        
        document.querySelector(`[data-tab="${tabName}"]`).classList.add('active');
        document.getElementById(`${tabName}Tab`).classList.add('active');
    }
    
    clearLogs() {
        Object.values(this.logs).forEach(log => log.innerHTML = '');
        this.stats = { requestCount: 0, messageCount: 0, eventCount: 0, dataTransferred: 0 };
        this.updateStats();
    }
    
    togglePause() {
        this.isPaused = !this.isPaused;
        const button = document.getElementById('pauseBtn');
        button.textContent = this.isPaused ? 'Resume' : 'Pause';
        button.className = this.isPaused ? 'btn btn-accent' : 'btn btn-primary';
        this.updateStatus(this.isPaused ? 'Monitoring paused' : 'Monitoring active', this.isPaused ? 'warning' : 'connected');
    }
    
    toggleCapture() {
        this.isCapturing = !this.isCapturing;
        const button = document.getElementById('captureBtn');
        button.textContent = this.isCapturing ? 'Stop Capture' : 'Start Capture';
        button.className = this.isCapturing ? 'btn btn-accent' : 'btn btn-secondary';
        
        if (this.isCapturing) {
            this.startAdvancedCapture();
        } else {
            this.stopAdvancedCapture();
        }
    }
    
    startAdvancedCapture() {
        // Advanced monitoring techniques
        this.logEvent('Capture started', 'Advanced monitoring enabled');
        
        // Monitor performance entries
        this.performanceObserver = new PerformanceObserver((list) => {
            for (const entry of list.getEntries()) {
                if (entry.entryType === 'navigation' || entry.entryType === 'resource') {
                    this.logNetworkRequest({
                        method: 'RESOURCE',
                        url: entry.name,
                        status: 'LOADED',
                        duration: entry.duration,
                        size: entry.transferSize || 0,
                        type: 'performance'
                    });
                }
            }
        });
        
        this.performanceObserver.observe({ entryTypes: ['navigation', 'resource'] });
    }
    
    stopAdvancedCapture() {
        this.logEvent('Capture stopped', 'Advanced monitoring disabled');
        if (this.performanceObserver) {
            this.performanceObserver.disconnect();
        }
    }
    
    updateStatus(message, type = 'info') {
        this.statusText.textContent = message;
        this.statusDot.className = `status-dot ${type}`;
    }
    
    updateStats() {
        document.getElementById('requestCount').textContent = this.stats.requestCount;
        document.getElementById('messageCount').textContent = this.stats.messageCount;
        document.getElementById('eventCount').textContent = this.stats.eventCount;
        document.getElementById('dataTransferred').textContent = this.formatBytes(this.stats.dataTransferred);
    }
    
    truncateData(data) {
        const str = typeof data === 'string' ? data : JSON.stringify(data);
        return str.length > 500 ? str.substring(0, 500) + '...' : str;
    }
    
    truncateUrl(url) {
        return url.length > 80 ? url.substring(0, 80) + '...' : url;
    }
    
    formatBytes(bytes) {
        if (bytes === 0) return '0 B';
        const k = 1024;
        const sizes = ['B', 'KB', 'MB', 'GB'];
        const i = Math.floor(Math.log(bytes) / Math.log(k));
        return parseFloat((bytes / Math.pow(k, i)).toFixed(1)) + ' ' + sizes[i];
    }
    
    scrollToBottom(element) {
        element.scrollTop = element.scrollHeight;
    }
    
    enterFullscreen() {
        this.fullscreenFrame.src = this.iframe.src;
        this.fullscreenOverlay.classList.add('active');
        this.logEvent('Fullscreen', 'Entered fullscreen mode');
        
        // Update status
        this.updateStatus('Fullscreen mode active', 'connected');
    }
    
    exitFullscreen() {
        this.fullscreenOverlay.classList.remove('active');
        this.fullscreenFrame.src = 'about:blank';
        this.logEvent('Fullscreen', 'Exited fullscreen mode');
        
        // Update status
        this.updateStatus('Monitoring active', 'connected');
    }
}

// Initialize the monitor when the page loads
document.addEventListener('DOMContentLoaded', () => {
    new WebSimMonitor();
});