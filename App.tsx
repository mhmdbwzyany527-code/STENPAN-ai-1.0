
import React, { useState, useEffect, useRef } from 'react';
import { ChatMessage, MessageRole } from './types';
import ChatMessageComponent from './components/ChatMessage';
import ChatInput from './components/ChatInput';
import Header from './components/Header';
import Sidebar from './components/Sidebar';
import { startChat, streamMessage } from './services/geminiService';
import { useLanguage } from './contexts/LanguageContext';
import ContactSupportModal from './components/ContactSupportModal';
import ZipToApkModal from './components/ZipToApkModal';
import LoginScreen from './components/LoginScreen';

const CHAT_DURATION_LIMIT = 15 * 60; // 15 minutes in seconds
const CHAT_EXPIRATION_DAYS = 3;

interface StoredChat {
  messages: ChatMessage[];
  lastUpdated: number;
  isSaved: boolean;
}

const App: React.FC = () => {
  const [isAuthenticated, setIsAuthenticated] = useState<boolean>(false);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [isChatSaved, setIsChatSaved] = useState<boolean>(false);
  const [isLoading, setIsLoading] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [lastMessageOnError, setLastMessageOnError] = useState<string | null>(null);
  const [isSidebarOpen, setSidebarOpen] = useState(false);
  const [isSupportModalOpen, setSupportModalOpen] = useState(false);
  const [isZipModalOpen, setZipModalOpen] = useState(false);
  const [score, setScore] = useState<number>(0);
  const [timer, setTimer] = useState<number>(0);
  const [isTimerActive, setIsTimerActive] = useState<boolean>(false);
  const chatContainerRef = useRef<HTMLDivElement>(null);
  const { t, language } = useLanguage();

  const isTimeUp = isTimerActive && timer >= CHAT_DURATION_LIMIT;

  useEffect(() => {
    try {
        const authStatus = localStorage.getItem('steinpan-auth');
        if (authStatus === 'true') {
            setIsAuthenticated(true);
        }
    } catch (error) {
        console.error("Failed to check auth status:", error);
    }
    startChat();
  }, []);

  // Load chat history on initial mount
  useEffect(() => {
    if (!isAuthenticated) return;
    try {
      const savedData = localStorage.getItem('steinpan-chat-history');
      if (savedData) {
        const parsedData: StoredChat = JSON.parse(savedData);
        const expirationTime = Date.now() - CHAT_EXPIRATION_DAYS * 24 * 60 * 60 * 1000;

        if (!parsedData.isSaved && parsedData.lastUpdated < expirationTime) {
          localStorage.removeItem('steinpan-chat-history');
          setMessages([]); // Will be populated by the initial message effect
        } else if (Array.isArray(parsedData.messages) && parsedData.messages.length > 0) {
          setMessages(parsedData.messages);
          setIsChatSaved(parsedData.isSaved || false);
        }
      }
    } catch (error) {
      console.error("Failed to load chat history:", error);
      localStorage.removeItem('steinpan-chat-history');
    }
  }, [isAuthenticated]);

  useEffect(() => {
    if (!isAuthenticated) return;
    try {
      const savedScore = localStorage.getItem('steinpan-score');
      const currentScore = savedScore ? parseInt(savedScore, 10) : 0;
      const newScore = currentScore + 1;
      localStorage.setItem('steinpan-score', newScore.toString());
      setScore(newScore);
    } catch (error) {
      console.error("Failed to update score:", error);
      setScore(1);
    }
  }, [isAuthenticated]);

  // Effect to set initial message when there's no conversation history
  useEffect(() => {
    if (!isAuthenticated) return;
    // A slight delay to ensure it runs after the initial load effect has cleared messages if necessary.
    const timer = setTimeout(() => {
      if (messages.length === 0) {
        setMessages([{ role: MessageRole.MODEL, content: t('initialMessage') }]);
      }
    }, 0);
    return () => clearTimeout(timer);
  }, [messages.length, t, language, isAuthenticated]);

  // Effect to save chat history to localStorage
  useEffect(() => {
    if (!isAuthenticated) return;
    // Don't save if it's just the initial message and no user interaction.
    if (messages.length > 1 || (messages.length === 1 && messages[0].role !== MessageRole.MODEL)) {
      const chatData: StoredChat = {
        messages,
        lastUpdated: Date.now(),
        isSaved: isChatSaved,
      };
      localStorage.setItem('steinpan-chat-history', JSON.stringify(chatData));
    }
  }, [messages, isChatSaved, isAuthenticated]);

  useEffect(() => {
    if (chatContainerRef.current) {
      chatContainerRef.current.scrollTop = chatContainerRef.current.scrollHeight;
    }
  }, [messages]);

  useEffect(() => {
    let interval: number | undefined;
    if (isTimerActive) {
      interval = window.setInterval(() => {
        setTimer(prevTimer => {
          if (prevTimer >= CHAT_DURATION_LIMIT) {
            window.clearInterval(interval);
            return CHAT_DURATION_LIMIT;
          }
          return prevTimer + 1;
        });
      }, 1000);
    }
    return () => {
      if (interval) {
        window.clearInterval(interval);
      }
    };
  }, [isTimerActive]);

  const handleSendMessage = async (userMessage: string) => {
    if (isTimeUp) return;

    if (!isTimerActive && messages.length > 0) {
      setIsTimerActive(true);
    }
    setError(null);
    setLastMessageOnError(null);
    setIsLoading(true);

    setMessages(prev => {
        const lastMessage = prev[prev.length - 1];
        // Prevent adding duplicate user message on retry
        if (lastMessage?.role === MessageRole.USER && lastMessage?.content === userMessage) {
            return [...prev, { role: MessageRole.MODEL, content: '' }];
        }
        const newUserMessage: ChatMessage = { role: MessageRole.USER, content: userMessage };
        return [...prev, newUserMessage, { role: MessageRole.MODEL, content: '' }];
    });


    try {
      const stream = streamMessage(userMessage);
      let fullResponse = '';
      for await (const chunk of stream) {
        fullResponse += chunk;
        setMessages(prev => {
          const newMessages = [...prev];
          if (newMessages.length > 0) {
            newMessages[newMessages.length - 1].content = fullResponse;
          }
          return newMessages;
        });
      }
    } catch (err: unknown) {
      let errorMessage = t('aiUnavailableError');
      
      let errorText = '';
      if (err instanceof Error) {
        errorText = err.message;
      } else if (typeof err === 'object' && err !== null) {
        errorText = JSON.stringify(err);
      } else {
        errorText = String(err);
      }

      if (errorText.includes('429') || errorText.toUpperCase().includes('RESOURCE_EXHAUSTED')) {
        errorMessage = t('rateLimitError');
      }
      
      setError(errorMessage);
      setLastMessageOnError(userMessage);
      setMessages(prev => prev.slice(0, -1)); // Remove the placeholder message
    } finally {
      setIsLoading(false);
    }
  };

  const handleNewChat = () => {
    setIsLoading(false);
    setError(null);
    setLastMessageOnError(null);
    setIsTimerActive(false);
    setTimer(0);
    setIsChatSaved(false);
    startChat();
    localStorage.removeItem('steinpan-chat-history');
    setMessages([{ role: MessageRole.MODEL, content: t('initialMessage') }]);
  };

  const handleSaveChat = () => {
    setIsChatSaved(true);
  };

  const handleRetry = () => {
    if (lastMessageOnError) {
      handleSendMessage(lastMessageOnError);
    }
  };
  
  const handleLoginSuccess = () => {
    localStorage.setItem('steinpan-auth', 'true');
    setIsAuthenticated(true);
  };
  
  const handleLogout = () => {
    localStorage.removeItem('steinpan-auth');
    localStorage.removeItem('steinpan-chat-history');
    setIsAuthenticated(false);
    setMessages([]);
    setScore(0);
    setTimer(0);
    setIsTimerActive(false);
  };


  if (!isAuthenticated) {
    return <LoginScreen onLoginSuccess={handleLoginSuccess} />;
  }

  return (
    <div className="flex flex-col h-screen bg-white dark:bg-gray-900 text-gray-800 dark:text-gray-100 font-sans transition-colors duration-300">
      <Sidebar 
        isOpen={isSidebarOpen} 
        onClose={() => setSidebarOpen(false)} 
        onClearHistory={handleNewChat}
        onContactSupport={() => setSupportModalOpen(true)}
        onConvertZip={() => setZipModalOpen(true)}
        onSaveChat={handleSaveChat}
        isChatSaved={isChatSaved}
        score={score}
        onLogout={handleLogout}
      />

      <ContactSupportModal
        isOpen={isSupportModalOpen}
        onClose={() => setSupportModalOpen(false)}
      />

      <ZipToApkModal
        isOpen={isZipModalOpen}
        onClose={() => setZipModalOpen(false)}
      />
      
      <div className="flex flex-col h-full w-full">
        <Header 
          onToggleSidebar={() => setSidebarOpen(true)} 
          onNewChat={handleNewChat}
          timer={timer}
          isTimerActive={isTimerActive}
        />

        <main ref={chatContainerRef} className="flex-1 overflow-y-auto">
          <div className="max-w-4xl mx-auto">
              {messages.map((msg, index) => (
                  <ChatMessageComponent key={index} message={msg} />
              ))}
          </div>
        </main>

        {error && (
          <div className="p-4 bg-red-100 dark:bg-red-900/50 text-red-700 dark:text-red-300 text-center flex items-center justify-center gap-4">
            <p>{error}</p>
            {lastMessageOnError && (
              <button
                onClick={handleRetry}
                disabled={isLoading}
                className="px-4 py-1.5 font-semibold text-white bg-red-500 rounded-lg hover:bg-red-600 dark:bg-red-600 dark:hover:bg-red-700 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-red-500 dark:focus:ring-offset-gray-900 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                aria-label={t('retry')}
              >
                {t('retry')}
              </button>
            )}
          </div>
        )}

        {isTimeUp && (
          <div className="p-4 bg-yellow-100 dark:bg-yellow-900/50 text-yellow-700 dark:text-yellow-300 text-center">
            <p>{t('sessionEndedMessage')}</p>
          </div>
        )}

        <ChatInput onSendMessage={handleSendMessage} isLoading={isLoading || isTimeUp} />
      </div>
    </div>
  );
};

export default App;
