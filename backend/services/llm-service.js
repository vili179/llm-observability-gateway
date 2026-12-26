const axios = require('axios');
require('dotenv').config();

class CircuitBreaker {
  constructor(failureThreshold = 3, timeout = 30000) {
    this.failureThreshold = failureThreshold;
    this.timeout = timeout;
    this.failures = 0;
    this.state = 'CLOSED';
    this.nextAttempt = Date.now();
  }

  async call(fn) {
    if (this.state === 'OPEN') {
      if (Date.now() > this.nextAttempt) {
        this.state = 'HALF_OPEN';
      } else {
        throw new Error('Circuit breaker is OPEN');
      }
    }

    try {
      const result = await fn();
      this.reset();
      return result;
    } catch (error) {
      this.recordFailure();
      throw error;
    }
  }

  recordFailure() {
    this.failures++;
    if (this.failures >= this.failureThreshold) {
      this.state = 'OPEN';
      this.nextAttempt = Date.now() + this.timeout;
    }
  }

  reset() {
    this.failures = 0;
    this.state = 'CLOSED';
  }
}

class RequestQueue {
  constructor(concurrency = 2, rateLimit = 50) {
    this.queue = [];
    this.concurrency = concurrency;
    this.rateLimit = rateLimit;
    this.active = 0;
    this.requestsThisMinute = 0;
    setInterval(() => this.requestsThisMinute = 0, 60000);
  }

  async add(task, priority = 5) {
    return new Promise((resolve, reject) => {
      this.queue.push({ task, resolve, reject, priority, timestamp: Date.now() });
      this.queue.sort((a, b) => b.priority - a.priority);
      this.process();
    });
  }

  async process() {
    if (this.active >= this.concurrency || this.requestsThisMinute >= this.rateLimit || this.queue.length === 0) {
      return;
    }

    this.active++;
    const { task, resolve, reject } = this.queue.shift();

    try {
      this.requestsThisMinute++;
      const result = await task();
      resolve(result);
    } catch (error) {
      reject(error);
    } finally {
      this.active--;
      this.process();
    }
  }
}

class GeminiProvider {
  constructor(apiKey) {
    this.name = 'gemini';
    this.apiKey = apiKey;
    this.models = ['gemini-2.5-flash', 'gemini-2.5-pro', 'gemini-2.0-flash'];
    this.currentModelIndex = 0;
    this.circuitBreaker = new CircuitBreaker();
    this.failures = 0;
    this.enabled = true;
  }

  async generate(prompt) {
    if (!this.enabled) {
      throw new Error('Gemini provider is disabled');
    }

    return this.circuitBreaker.call(async () => {
      const model = this.models[this.currentModelIndex];
      
      try {
        const response = await axios.post(
          `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${this.apiKey}`,
          {
            contents: [{
              parts: [{ text: prompt }]
            }]
          },
          {
            timeout: 30000,
            headers: { 'Content-Type': 'application/json' }
          }
        );

        const text = response.data.candidates[0].content.parts[0].text;
        this.failures = 0;
        
        return {
          text,
          model,
          provider: this.name
        };
      } catch (error) {
        this.failures++;
        
        if (this.failures >= 3) {
          this.currentModelIndex = (this.currentModelIndex + 1) % this.models.length;
          this.failures = 0;
          console.log(`Switching to next Gemini model: ${this.models[this.currentModelIndex]}`);
        }
        
        if (this.failures >= 6) {
          this.enabled = false;
          console.log('All Gemini models failed, disabling provider');
        }
        
        throw error;
      }
    });
  }

  reset() {
    this.failures = 0;
    this.enabled = true;
    this.currentModelIndex = 0;
    this.circuitBreaker.reset();
  }
}

class GroqProvider {
  constructor(apiKey) {
    this.name = 'groq';
    this.apiKey = apiKey;
    this.models = [
      'mixtral-8x7b-32768',
      'llama2-70b-4096',
      'gemma-7b-it'
    ];
    this.currentModelIndex = 0;
    this.circuitBreaker = new CircuitBreaker();
    this.failures = 0;
    this.enabled = true;
  }

  async generate(prompt) {
    if (!this.enabled) {
      throw new Error('Groq provider is disabled');
    }

    return this.circuitBreaker.call(async () => {
      const model = this.models[this.currentModelIndex];
      
      try {
        const response = await axios.post(
          'https://api.groq.com/openai/v1/chat/completions',
          {
            model: model,
            messages: [{ role: 'user', content: prompt }]
          },
          {
            timeout: 30000,
            headers: {
              'Authorization': `Bearer ${this.apiKey}`,
              'Content-Type': 'application/json'
            }
          }
        );

        const text = response.data.choices[0].message.content;
        this.failures = 0;
        
        return {
          text,
          model,
          provider: this.name
        };
      } catch (error) {
        this.failures++;
        
        if (this.failures >= 2) {
          this.currentModelIndex = (this.currentModelIndex + 1) % this.models.length;
          this.failures = 0;
          console.log(`Switching to next Groq model: ${this.models[this.currentModelIndex]}`);
        }
        
        if (this.failures >= 4) {
          this.enabled = false;
          console.log('All Groq models failed, disabling provider');
        }
        
        throw error;
      }
    });
  }

  reset() {
    this.failures = 0;
    this.enabled = true;
    this.currentModelIndex = 0;
    this.circuitBreaker.reset();
  }
}

class OpenRouterProvider {
  constructor(apiKey) {
    this.name = 'openrouter';
    this.apiKey = apiKey;
    this.models = [
      'mistralai/mixtral-8x7b-instruct',
      'meta-llama/llama-3-8b-instruct',
      'google/gemma-7b-it'
    ];
    this.currentModelIndex = 0;
    this.circuitBreaker = new CircuitBreaker();
    this.failures = 0;
    this.enabled = true;
  }

  async generate(prompt) {
    if (!this.enabled) {
      throw new Error('OpenRouter provider is disabled');
    }

    return this.circuitBreaker.call(async () => {
      const model = this.models[this.currentModelIndex];
      
      try {
        const response = await axios.post(
          'https://openrouter.ai/api/v1/chat/completions',
          {
            model: model,
            messages: [{ role: 'user', content: prompt }]
          },
          {
            timeout: 30000,
            headers: {
              'Authorization': `Bearer ${this.apiKey}`,
              'Content-Type': 'application/json',
              'HTTP-Referer': 'http://localhost:8888',
              'X-Title': 'LLM Observability'
            }
          }
        );

        const text = response.data.choices[0].message.content;
        this.failures = 0;
        
        return {
          text,
          model,
          provider: this.name
        };
      } catch (error) {
        this.failures++;
        
        if (this.failures >= 2) {
          this.currentModelIndex = (this.currentModelIndex + 1) % this.models.length;
          this.failures = 0;
          console.log(`Switching to next OpenRouter model: ${this.models[this.currentModelIndex]}`);
        }
        
        if (this.failures >= 4) {
          this.enabled = false;
          console.log('All OpenRouter models failed, disabling provider');
        }
        
        throw error;
      }
    });
  }

  reset() {
    this.failures = 0;
    this.enabled = true;
    this.currentModelIndex = 0;
    this.circuitBreaker.reset();
  }
}

class LLMService {
  constructor() {
    this.providers = [];
    this.queue = new RequestQueue(2, 50);
    this.metrics = {
      requests: 0,
      errors: 0,
      providerStats: {}
    };
    
    this.setupProviders();
  }

  setupProviders() {
    if (process.env.GEMINI_API_KEY) {
      this.providers.push(new GeminiProvider(process.env.GEMINI_API_KEY));
      this.metrics.providerStats.gemini = { requests: 0, errors: 0, lastUsed: null };
    }

    if (process.env.GROQ_API_KEY) {
      this.providers.push(new GroqProvider(process.env.GROQ_API_KEY));
      this.metrics.providerStats.groq = { requests: 0, errors: 0, lastUsed: null };
    }

    if (process.env.OPENROUTER_API_KEY) {
      this.providers.push(new OpenRouterProvider(process.env.OPENROUTER_API_KEY));
      this.metrics.providerStats.openrouter = { requests: 0, errors: 0, lastUsed: null };
    }
  }

  async generateContent(prompt, options = {}) {
    const {
      priority = 5,
      timeout = 30000
    } = options;

    return this.queue.add(async () => {
      const startTime = Date.now();
      const errors = [];

      const shuffledProviders = [...this.providers].sort(() => Math.random() - 0.5);

      for (const provider of shuffledProviders) {
        if (!provider.enabled) continue;

        try {
          const result = await Promise.race([
            provider.generate(prompt),
            new Promise((_, reject) => 
              setTimeout(() => reject(new Error('Provider timeout')), timeout)
            )
          ]);

          this.metrics.requests++;
          this.metrics.providerStats[provider.name].requests++;
          this.metrics.providerStats[provider.name].lastUsed = new Date();

          return {
            response: result.text,
            provider: result.provider,
            model: result.model,
            latency: Date.now() - startTime,
            status: 'success',
            fallbacks: errors.length
          };
        } catch (error) {
          errors.push({
            provider: provider.name,
            error: error.message
          });
          this.metrics.errors++;
          this.metrics.providerStats[provider.name].errors++;
        }
      }

      return {
        response: `All providers failed: ${JSON.stringify(errors)}`,
        latency: Date.now() - startTime,
        status: 'error',
        errors
      };
    }, priority);
  }

  async generateWithRetry(prompt, options = {}) {
    const {
      maxRetries = 3,
      initialDelay = 1000
    } = options;

    for (let attempt = 1; attempt <= maxRetries; attempt++) {
      const result = await this.generateContent(prompt);
      
      if (result.status === 'success') {
        return result;
      }
      
      if (attempt < maxRetries) {
        const delay = initialDelay * Math.pow(2, attempt - 1);
        console.log(`Attempt ${attempt} failed, retrying in ${delay}ms...`);
        await new Promise(resolve => setTimeout(resolve, delay));
      }
    }

    return {
      response: 'Max retries exceeded',
      status: 'error'
    };
  }

  getAvailableProviders() {
    return this.providers
      .filter(p => p.enabled)
      .map(p => ({
        name: p.name,
        models: p.models,
        currentModel: p.models[p.currentModelIndex],
        failures: p.failures
      }));
  }

  getMetrics() {
    return this.metrics;
  }

  resetProvider(providerName) {
    const provider = this.providers.find(p => p.name === providerName);
    if (provider) {
      provider.reset();
    }
  }
}

module.exports = LLMService;