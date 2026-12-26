const express = require('express');
const cors = require('cors');
require('dotenv').config();

const LLMService = require('./services/llm-service');
const llmRoutes = require('./routes/llm');

const app = express();
const PORT = process.env.PORT || 8888;

app.use(cors());
app.use(express.json());

const llmService = new LLMService();

app.use('/api/llm', llmRoutes);

app.get('/api/health', (req, res) => {
  res.json({ 
    status: 'ok',
    providers: llmService.getAvailableProviders().map(p => p.name)
  });
});

app.get('/api/stats', async (req, res) => {
  try {
    const LLMCall = require('./models/LLMCall');
    const llmCall = new LLMCall();
    const calls = await llmCall.getAll();
    
    const total = calls.length;
    const avgLatency = total > 0 
      ? Math.round(calls.reduce((sum, call) => sum + call.latency, 0) / total)
      : 0;
    
    const providerStats = llmService.getMetrics();
    
    res.json({ 
      total, 
      avgLatency,
      providerStats
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.post('/api/generate', async (req, res) => {
  try {
    const { prompt, priority = 5, timeout = 30000 } = req.body;
    
    if (!prompt) {
      return res.status(400).json({ error: 'missing_prompt' });
    }

    const result = await llmService.generateContent(prompt, { priority, timeout });

    if (result.status === 'success') {
      const LLMCall = require('./models/LLMCall');
      const llmCall = new LLMCall();

      await llmCall.create({
        prompt,
        response: result.response,
        model: `${result.provider}:${result.model}`,
        latency: result.latency,
        parameters: { priority, timeout },
        metadata: {
          provider: result.provider,
          model: result.model,
          fallbacks: result.fallbacks
        },
        status: 'success'
      });
    }
    
    res.json(result);
    
  } catch (error) {
    console.error('Generate error:', error);
    res.status(500).json({ 
      status: 'error',
      response: error.message,
      error: error.message 
    });
  }
});

app.get('/api/history', async (req, res) => {
  try {
    const LLMCall = require('./models/LLMCall');
    const llmCall = new LLMCall();
    const calls = await llmCall.getAll();
    res.json(calls);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.get('/api/providers', (req, res) => {
  try {
    res.json({
      available: llmService.getAvailableProviders(),
      metrics: llmService.getMetrics()
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.post('/api/providers/:name/reset', (req, res) => {
  try {
    const { name } = req.params;
    llmService.resetProvider(name);
    res.json({ 
      success: true, 
      message: `Provider ${name} reset successfully` 
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
  console.log('Available providers:', llmService.getAvailableProviders().map(p => p.name));
});