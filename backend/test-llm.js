const LLMService = require('./services/llm-service');

const llm = new LLMService();

async function test() {
  console.log('Testing LLM Service with fallback providers...\n');
  
  console.log('Available providers:', llm.getAvailableProviders().map(p => p.name));
  console.log('\n');
  
  const result = await llm.generateContent(
    'Explain machine learning in 2 sentences',
    { priority: 5, timeout: 30000 }
  );
  
  console.log('Status:', result.status);
  console.log('Provider:', result.provider);
  console.log('Model:', result.model);
  console.log('Response:', result.response);
  console.log('Latency:', result.latency, 'ms');
  console.log('Fallbacks used:', result.fallbacks);
  console.log('\nMetrics:', JSON.stringify(llm.getMetrics(), null, 2));
}

test().catch(console.error);
