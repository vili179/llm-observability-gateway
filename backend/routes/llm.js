const express = require('express');
const { ObjectId } = require('mongodb');
const router = express.Router();
const LLMCall = require('../models/LLMCall');
const LLMService = require('../services/llm-service');

const llmService = new LLMService();

router.post('/log', async (req, res) => {
  try {
    const { prompt, response, model, parameters, metadata } = req.body;
    
    const llmCall = new LLMCall();
    const result = await llmCall.create({
      prompt,
      response,
      model: model || 'gpt-3.5-turbo',
      parameters: parameters || {},
      metadata: metadata || {},
      status: 'success'
    });

    res.json({ 
      success: true, 
      id: result.insertedId
    });
  } catch (error) {
    console.error('Error logging LLM call:', error);
    res.status(500).json({ 
      success: false, 
      error: 'Failed to log LLM call' 
    });
  }
});

router.post('/generate', async (req, res) => {
  try {
    const { prompt, priority = 5, timeout = 30000 } = req.body;
    
    const result = await llmService.generateContent(prompt, { priority, timeout });
    
    if (result.status === 'success') {
      const llmCall = new LLMCall();
      await llmCall.create({
        prompt,
        response: result.response,
        model: `${result.provider}:${result.model}`,
        parameters: { priority, timeout },
        metadata: {
          provider: result.provider,
          model: result.model,
          latency: result.latency,
          fallbacks: result.fallbacks
        },
        status: 'success'
      });
    }
    
    res.json(result);
  } catch (error) {
    console.error('Error generating content:', error);
    res.status(500).json({ 
      success: false, 
      error: 'Failed to generate content',
      message: error.message
    });
  }
});

router.get('/providers', async (req, res) => {
  try {
    const providers = llmService.getAvailableProviders();
    const metrics = llmService.getMetrics();
    
    res.json({
      success: true,
      data: {
        available: providers,
        metrics: metrics
      }
    });
  } catch (error) {
    console.error('Error fetching providers:', error);
    res.status(500).json({ 
      success: false, 
      error: 'Failed to fetch providers' 
    });
  }
});

router.post('/providers/:name/reset', async (req, res) => {
  try {
    const { name } = req.params;
    llmService.resetProvider(name);
    
    res.json({
      success: true,
      message: `Provider ${name} reset successfully`
    });
  } catch (error) {
    console.error('Error resetting provider:', error);
    res.status(500).json({ 
      success: false, 
      error: 'Failed to reset provider' 
    });
  }
});

router.get('/history', async (req, res) => {
  try {
    const llmCall = new LLMCall();
    const calls = await llmCall.getAll();
    
    res.json({
      success: true,
      data: calls,
      count: calls.length
    });
  } catch (error) {
    console.error('Error fetching history:', error);
    res.status(500).json({ 
      success: false, 
      error: 'Failed to fetch history' 
    });
  }
});

router.get('/history/:id', async (req, res) => {
  try {
    const { id } = req.params;
    const llmCall = new LLMCall();
    await llmCall.connect();
    
    const call = await llmCall.collection.findOne({ 
      _id: new ObjectId(id) 
    });
    
    await llmCall.client.close();
    
    if (!call) {
      return res.status(404).json({ 
        success: false, 
        error: 'Call not found' 
      });
    }
    
    res.json({ success: true, data: call });
  } catch (error) {
    console.error('Error fetching call:', error);
    res.status(500).json({ 
      success: false, 
      error: 'Failed to fetch call' 
    });
  }
});

router.delete('/history', async (req, res) => {
  try {
    const llmCall = new LLMCall();
    await llmCall.connect();
    
    const result = await llmCall.collection.deleteMany({});
    await llmCall.client.close();
    
    res.json({
      success: true,
      message: `Deleted ${result.deletedCount} records`,
      count: result.deletedCount
    });
  } catch (error) {
    console.error('Error clearing history:', error);
    res.status(500).json({ 
      success: false, 
      error: 'Failed to clear history' 
    });
  }
});

router.delete('/history/:id', async (req, res) => {
  try {
    const { id } = req.params;
    const llmCall = new LLMCall();
    await llmCall.connect();
    
    const result = await llmCall.collection.deleteOne({ 
      _id: new ObjectId(id) 
    });
    
    await llmCall.client.close();
    
    if (result.deletedCount === 0) {
      return res.status(404).json({ 
        success: false, 
        error: 'Call not found' 
      });
    }
    
    res.json({ 
      success: true, 
      message: 'Record deleted successfully' 
    });
  } catch (error) {
    console.error('Error deleting call:', error);
    res.status(500).json({ 
      success: false, 
      error: 'Failed to delete call' 
    });
  }
});

module.exports = router;