import React, { useState, useEffect } from 'react';
import axios from 'axios';

function HistoryPage() {
  const [history, setHistory] = useState([]);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    fetchHistory();
  }, []);

  const fetchHistory = async () => {
    const res = await axios.get('http://localhost:8888/api/history');
    setHistory(res.data);
  };

  const clearHistory = async () => {
    if (window.confirm('Are you sure you want to delete all history?')) {
      setLoading(true);
      try {
        await axios.delete('http://localhost:8888/api/history');
        setHistory([]);
        alert('History cleared successfully');
      } catch (error) {
        alert('Failed to clear history');
      }
      setLoading(false);
    }
  };

  const deleteSingle = async (id) => {
    if (window.confirm('Delete this record?')) {
      try {
        await axios.delete(`http://localhost:8888/api/history/${id}`);
        fetchHistory();
      } catch (error) {
        alert('Failed to delete');
      }
    }
  };

  return (
    <div className="history-container">
      <div className="header">
        <h2>LLM Call History</h2>
        {history.length > 0 && (
          <button 
            onClick={clearHistory} 
            disabled={loading}
            className="clear-btn"
          >
            {loading ? 'Clearing...' : 'Clear All History'}
          </button>
        )}
      </div>

      <div className="history-list">
        {history.map(item => (
          <div key={item._id} className="history-item">
            <div className="item-header">
              <span className="model">{item.model}</span>
              <span className="time">{new Date(item.timestamp).toLocaleString()}</span>
              <button 
                onClick={() => deleteSingle(item._id)}
                className="delete-btn"
              >
                ×
              </button>
            </div>
            <div className="prompt">Q: {item.prompt}</div>
            <div className="response">A: {item.response}</div>
          </div>
        ))}
      </div>

      <style jsx>{`
        .history-container {
          padding: 20px;
          max-width: 800px;
          margin: 0 auto;
        }
        .header {
          display: flex;
          justify-content: space-between;
          align-items: center;
          margin-bottom: 20px;
        }
        .clear-btn {
          background: #ff4444;
          color: white;
          border: none;
          padding: 8px 16px;
          border-radius: 4px;
          cursor: pointer;
        }
        .clear-btn:hover {
          background: #cc0000;
        }
        .history-item {
          border: 1px solid #ddd;
          border-radius: 8px;
          padding: 15px;
          margin-bottom: 15px;
          position: relative;
        }
        .item-header {
          display: flex;
          justify-content: space-between;
          margin-bottom: 10px;
          color: #666;
        }
        .model {
          background: #e0e0e0;
          padding: 2px 8px;
          border-radius: 4px;
        }
        .prompt {
          font-weight: bold;
          margin-bottom: 8px;
        }
        .response {
          color: #333;
        }
        .delete-btn {
          background: none;
          border: none;
          color: #999;
          font-size: 20px;
          cursor: pointer;
        }
        .delete-btn:hover {
          color: #ff4444;
        }
      }</style>
    </div>
  );
}

export default HistoryPage;