import { ThemedText } from '@/components/ThemedText';
import { ThemedView } from '@/components/ThemedView';
import { useThemeColor } from '@/hooks/useThemeColor';
import { Ionicons } from '@expo/vector-icons';
import {
  initialize,
  toggleRecording,
  useExpoTwoWayAudioEventListener,
  useMicrophonePermissions,
  type MicrophoneDataCallback
} from '@speechmatics/expo-two-way-audio';
import {
  completionStream,
  LLAMA_3_2_1B_INSTRUCT_Q4_0,
  loadModel,
  transcribe,
  WHISPER_TINY,
  type Message,
  type ModelProgressUpdate
} from '@tetherto/qvac-sdk';
import { Buffer } from 'buffer';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  KeyboardAvoidingView,
  Linking,
  Platform,
  ScrollView,
  StyleSheet,
  TextInput,
  TouchableOpacity,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

interface ChatMessage extends Message {
  id: string;
  timestamp: number;
}

export default function HomeScreen() {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [inputText, setInputText] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [isModelLoading, setIsModelLoading] = useState(true);
  const [modelId, setModelId] = useState<string | null>(null);
  const [whisperModelId, setWhisperModelId] = useState<string | null>(null);
  const [downloadProgress, setDownloadProgress] = useState<ModelProgressUpdate | null>(null);
  const [isGenerating, setIsGenerating] = useState(false);
  const [isRecording, setIsRecording] = useState(false);
  const [isTranscribing, setIsTranscribing] = useState(false);
  const [audioBuffer, setAudioBuffer] = useState<Buffer[]>([]);
  
  const scrollViewRef = useRef<ScrollView>(null);
  const backgroundColor = useThemeColor({}, 'background');
  const textColor = useThemeColor({}, 'text');
  const tintColor = useThemeColor({}, 'tint');
  
  // Audio permissions
  const [micPermission, requestMicPermission] = useMicrophonePermissions();

  // Audio data listener
  useExpoTwoWayAudioEventListener(
    "onMicrophoneData",
    useCallback<MicrophoneDataCallback>((event) => {
      if (isRecording) {
        const buffer = Buffer.from(event.data, "base64");
        setAudioBuffer(prev => [...prev, buffer]);
      }
    }, [isRecording]),
  );

  useEffect(() => {
    initializeModel();
    initializeAudio();
  }, []);

  // Monitor permission changes
  useEffect(() => {
    console.log('Microphone permission status changed:', micPermission);
  }, [micPermission]);

  const initializeAudio = async () => {
    try {
      console.log('Initializing audio system...');
      await initialize();
      console.log('Audio system initialized successfully');
    } catch (error) {
      console.error('Failed to initialize audio:', error);
      Alert.alert('Audio Error', 'Failed to initialize audio system. Voice recording may not work properly.');
    }
  };

  const initializeModel = async () => {
    try {
      setIsModelLoading(true);
      setDownloadProgress(null);
      
      // First download the LLM model with progress tracking
      await loadModel(LLAMA_3_2_1B_INSTRUCT_Q4_0, {
        modelType: "llm",
        downloadOnly: true,
        onProgress: (progress) => {
          setDownloadProgress({
            ...progress,
            percentage: progress.percentage * 0.7, // 70% for LLM
          });
        },
      });
      
      // Then download the Whisper model
      await loadModel(WHISPER_TINY, {
        modelType: "whisper",
        downloadOnly: true,
        modelConfig: {
          mode: "caption",
          output_format: "plaintext",
          min_seconds: 1,
          max_seconds: 10,
          audio_format: "s16le",
        },
        onProgress: (progress) => {
          setDownloadProgress({
            ...progress,
            percentage: 70 + (progress.percentage * 0.3), // 30% for Whisper
          });
        },
      });
      
      // Load LLM into memory
      const llmId = await loadModel(LLAMA_3_2_1B_INSTRUCT_Q4_0, {
        modelType: "llm",
      });
      
      // Load Whisper into memory
      const whisperId = await loadModel(WHISPER_TINY, {
        modelType: "whisper",
        modelConfig: {
          mode: "caption",
          output_format: "plaintext",
          min_seconds: 1,
          max_seconds: 10,
          audio_format: "s16le", // 16-bit signed PCM little-endian (matches Speechmatics output)
        },
      });
      
      setModelId(llmId);
      setWhisperModelId(whisperId);
      setIsModelLoading(false);
      setDownloadProgress(null);
      
      // Add welcome message
      const welcomeMessage: ChatMessage = {
        id: 'welcome',
        role: 'assistant',
        content: 'Hello! I\'m Llama 3.2 Instruct with voice support. You can type or use the microphone to chat with me!',
        timestamp: Date.now(),
      };
      setMessages([welcomeMessage]);
      
    } catch (error) {
      console.error('Failed to initialize model:', error);
      setIsModelLoading(false);
      Alert.alert('Error', 'Failed to load the models. Please try again.');
    }
  };

  const sendMessage = async () => {
    if (!inputText.trim() || !modelId || isGenerating) return;

    const userMessage: ChatMessage = {
      id: Date.now().toString(),
      role: 'user',
      content: inputText.trim(),
      timestamp: Date.now(),
    };

    setMessages(prev => [...prev, userMessage]);
    setInputText('');
    setIsGenerating(true);

    try {
      // Prepare conversation history for the model
      const history = [...messages, userMessage].map(msg => ({
        role: msg.role,
        content: msg.content,
      }));

      // Create assistant message
      const assistantMessage: ChatMessage = {
        id: (Date.now() + 1).toString(),
        role: 'assistant',
        content: '',
        timestamp: Date.now(),
      };

      setMessages(prev => [...prev, assistantMessage]);

      // Stream the response
      let fullResponse = '';
      for await (const token of completionStream(modelId, history)) {
        if (token) {
          fullResponse += token;
          setMessages(prev => 
            prev.map(msg => 
              msg.id === assistantMessage.id 
                ? { ...msg, content: fullResponse }
                : msg
            )
          );
        }
      }
    } catch (error) {
      console.error('Failed to get completion:', error);
      Alert.alert('Error', 'Failed to get response from the model.');
    } finally {
      setIsGenerating(false);
    }
  };

  const startRecording = async () => {
    console.log('Current mic permission:', micPermission);
    
    if (!micPermission?.granted) {
      console.log('Requesting microphone permission...');
      try {
        const permission = await requestMicPermission();
        console.log('Permission result:', permission);
        
        if (!permission.granted) {
          Alert.alert(
            'Permission Required', 
            'Microphone permission is required for voice input. Please enable it in your device settings.',
            [
              { text: 'Cancel', style: 'cancel' },
              { text: 'Open Settings', onPress: () => {
                // This will work on both iOS and Android
                if (Platform.OS === 'ios') {
                  Linking.openURL('app-settings:');
                } else {
                  Linking.openURL('package:com.anonymous.expowhispertest');
                }
              }}
            ]
          );
          return;
        }
      } catch (error) {
        console.error('Error requesting permission:', error);
        Alert.alert('Permission Error', 'Failed to request microphone permission.');
        return;
      }
    }

    console.log('Starting recording...');
    setIsRecording(true);
    setAudioBuffer([]);
    
    try {
      await toggleRecording(true);
      console.log('Recording started successfully');
    } catch (error) {
      console.error('Error starting recording:', error);
      setIsRecording(false);
      Alert.alert('Recording Error', 'Failed to start recording. Please try again.');
    }
  };

  const stopRecording = async () => {
    setIsRecording(false);
    await toggleRecording(false);
    
    if (audioBuffer.length === 0) {
      Alert.alert('No Audio', 'No audio data was recorded. Please try again.');
      return;
    }

    await transcribeAudio();
  };

  const transcribeAudio = async () => {
    if (!whisperModelId || audioBuffer.length === 0) {
      Alert.alert('Error', 'Transcription model not ready or no audio data available.');
      return;
    }

    try {
      setIsTranscribing(true);
      
      // Combine all audio chunks into a single buffer
      const audioBufferForTranscription = Buffer.concat(audioBuffer);
      
      console.log(`Transcribing audio buffer of size: ${audioBufferForTranscription.length} bytes`);
      
      // Convert buffer to base64 string for transcription
      const audioBase64 = audioBufferForTranscription.toString('base64');
      
      // Transcribe the audio using base64 encoded data
      const transcription = await transcribe(whisperModelId, audioBase64);
      
      if (transcription.trim()) {
        console.log('Transcription successful:', transcription.trim());
        setInputText(transcription.trim());
      } else {
        console.log('No speech detected in transcription');
        Alert.alert('No Speech', 'No speech was detected in the recording. Please try again.');
      }
      
    } catch (error) {
      console.error('Transcription failed:', error);
      Alert.alert('Transcription Error', `Failed to transcribe audio: ${error instanceof Error ? error.message : 'Unknown error'}`);
    } finally {
      setIsTranscribing(false);
      setAudioBuffer([]);
    }
  };

  const formatBytes = (bytes: number): string => {
    if (bytes === 0) return '0 Bytes';
    const k = 1024;
    const sizes = ['Bytes', 'KB', 'MB', 'GB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
  };

  if (isModelLoading) {
    return (
      <SafeAreaView style={[styles.container, { backgroundColor }]}>
        <ThemedView style={styles.loadingContainer}>
          <ThemedText type="title" style={styles.loadingTitle}>
            Loading AI Models
          </ThemedText>
          
          {downloadProgress ? (
            <ThemedView style={styles.progressContainer}>
              <ThemedView style={styles.progressBar}>
                <ThemedView 
                  style={[
                    styles.progressFill, 
                    { 
                      width: `${downloadProgress.percentage}%`,
                      backgroundColor: tintColor 
                    }
                  ]} 
                />
              </ThemedView>
              <ThemedText style={styles.progressText}>
                {downloadProgress.percentage.toFixed(1)}% - {formatBytes(downloadProgress.downloaded)} / {formatBytes(downloadProgress.total)}
              </ThemedText>
            </ThemedView>
          ) : (
            <ThemedView style={styles.progressContainer}>
              <ActivityIndicator size="large" color={tintColor} />
              <ThemedText style={styles.progressText}>
                Initializing model...
              </ThemedText>
            </ThemedView>
          )}
          
          <ThemedText style={styles.loadingSubtext}>
            Please wait while the LLM and speech recognition models are being downloaded and loaded. This may take a few minutes on first run.
          </ThemedText>
        </ThemedView>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={[styles.container, { backgroundColor }]}>
      <KeyboardAvoidingView 
        style={styles.keyboardAvoidingView}
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
      >
        <ThemedView style={styles.header}>
          <ThemedText type="title">Llama 3.2 Chat</ThemedText>
          <ThemedText style={styles.subtitle}>Powered by QVAC SDK</ThemedText>
        </ThemedView>

        <ScrollView
          ref={scrollViewRef}
          style={styles.messagesContainer}
          contentContainerStyle={styles.messagesContent}
          onContentSizeChange={() => scrollViewRef.current?.scrollToEnd({ animated: true })}
        >
          {messages.map((message) => (
            <ThemedView
              key={message.id}
              style={[
                styles.messageContainer,
                message.role === 'user' ? styles.userMessage : styles.assistantMessage,
              ]}
            >
              <ThemedText style={styles.messageRole}>
                {message.role === 'user' ? 'You' : 'Llama 3.2'}
              </ThemedText>
              <ThemedText style={styles.messageContent}>
                {message.content}
              </ThemedText>
            </ThemedView>
          ))}
          {isGenerating && (
            <ThemedView style={styles.typingIndicator}>
              <ActivityIndicator size="small" color={tintColor} />
              <ThemedText style={styles.typingText}>Llama is thinking...</ThemedText>
            </ThemedView>
          )}
        </ScrollView>

        <ThemedView style={styles.inputContainer}>
          <TextInput
            style={[styles.textInput, { color: textColor, borderColor: tintColor }]}
            value={inputText}
            onChangeText={setInputText}
            placeholder="Type your message or use voice..."
            placeholderTextColor={textColor + '80'}
            multiline
            maxLength={1000}
            editable={!isGenerating && !isRecording && !isTranscribing}
          />
          
          {isTranscribing && (
            <ThemedView style={styles.transcribingIndicator}>
              <ActivityIndicator size="small" color={tintColor} />
              <ThemedText style={styles.transcribingText}>Transcribing...</ThemedText>
            </ThemedView>
          )}
          
          <TouchableOpacity
            style={[
              styles.micButton,
              { 
                backgroundColor: isRecording ? '#ff4444' : tintColor,
                opacity: (isGenerating || isTranscribing) ? 0.5 : 1 
              }
            ]}
            onPress={isRecording ? stopRecording : startRecording}
            disabled={isGenerating || isTranscribing}
          >
            <Ionicons 
              name={isRecording ? "stop" : "mic"} 
              size={20} 
              color="white" 
            />
          </TouchableOpacity>
          
          <TouchableOpacity
            style={[
              styles.sendButton,
              { 
                backgroundColor: tintColor,
                opacity: (!inputText.trim() || isGenerating || isRecording || isTranscribing) ? 0.5 : 1 
              }
            ]}
            onPress={sendMessage}
            disabled={!inputText.trim() || isGenerating || isRecording || isTranscribing}
          >
            <Ionicons name="send" size={16} color="white" />
          </TouchableOpacity>
        </ThemedView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  keyboardAvoidingView: {
    flex: 1,
  },
  loadingContainer: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    padding: 20,
  },
  loadingTitle: {
    textAlign: 'center',
    marginBottom: 30,
  },
  progressContainer: {
    width: '100%',
    alignItems: 'center',
    marginBottom: 20,
  },
  progressBar: {
    width: '100%',
    height: 8,
    backgroundColor: '#e0e0e0',
    borderRadius: 4,
    overflow: 'hidden',
    marginBottom: 10,
  },
  progressFill: {
    height: '100%',
    borderRadius: 4,
  },
  progressText: {
    fontSize: 14,
    textAlign: 'center',
    marginBottom: 10,
  },
  loadingSubtext: {
    textAlign: 'center',
    opacity: 0.7,
    fontSize: 14,
    lineHeight: 20,
  },
  header: {
    padding: 20,
    alignItems: 'center',
    borderBottomWidth: 1,
    borderBottomColor: '#e0e0e0',
  },
  subtitle: {
    fontSize: 14,
    opacity: 0.7,
    marginTop: 4,
  },
  messagesContainer: {
    flex: 1,
  },
  messagesContent: {
    padding: 16,
    paddingBottom: 20,
  },
  messageContainer: {
    marginBottom: 16,
    padding: 12,
    borderRadius: 12,
    maxWidth: '85%',
  },
  userMessage: {
    alignSelf: 'flex-end',
    backgroundColor: '#007AFF',
  },
  assistantMessage: {
    alignSelf: 'flex-start',
    backgroundColor: '#f0f0f0',
  },
  messageRole: {
    fontSize: 12,
    fontWeight: '600',
    marginBottom: 4,
    opacity: 0.8,
  },
  messageContent: {
    fontSize: 16,
    lineHeight: 22,
  },
  typingIndicator: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    backgroundColor: '#f0f0f0',
    padding: 12,
    borderRadius: 12,
    marginBottom: 16,
  },
  typingText: {
    marginLeft: 8,
    fontSize: 14,
    fontStyle: 'italic',
    opacity: 0.7,
  },
  inputContainer: {
    flexDirection: 'row',
    padding: 16,
    alignItems: 'flex-end',
    borderTopWidth: 1,
    borderTopColor: '#e0e0e0',
    position: 'relative',
  },
  textInput: {
    flex: 1,
    borderWidth: 1,
    borderRadius: 20,
    paddingHorizontal: 16,
    paddingVertical: 12,
    marginRight: 8,
    maxHeight: 100,
    fontSize: 16,
  },
  transcribingIndicator: {
    position: 'absolute',
    top: -40,
    left: 16,
    right: 16,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(0,0,0,0.8)',
    paddingVertical: 8,
    paddingHorizontal: 16,
    borderRadius: 20,
  },
  transcribingText: {
    color: 'white',
    marginLeft: 8,
    fontSize: 14,
  },
  micButton: {
    width: 44,
    height: 44,
    borderRadius: 22,
    justifyContent: 'center',
    alignItems: 'center',
    marginRight: 8,
  },
  sendButton: {
    width: 44,
    height: 44,
    borderRadius: 22,
    justifyContent: 'center',
    alignItems: 'center',
  },
  sendButtonText: {
    color: 'white',
    fontWeight: '600',
    fontSize: 16,
  },
});
