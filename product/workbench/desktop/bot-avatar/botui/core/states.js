// The state vocabulary shared by every theme. A theme decides how each state
// looks; the names and their meaning are fixed here so a product can switch
// themes without changing its own code.

export const STATE_GROUPS = {life: '工作流程', mood: '情绪反应', signal: '信号', product: '产品场景', brand: '展示'};

export const STATES = {
  idle: {zh: '空闲', group: 'life'}, listening: {zh: '倾听', group: 'life'}, thinking: {zh: '思考', group: 'life'},
  streaming: {zh: '输出', group: 'life'}, searching: {zh: '搜索', group: 'life'}, reading: {zh: '阅读', group: 'life'},
  working: {zh: '干活', group: 'life'}, coding: {zh: '写代码', group: 'life'}, running: {zh: '运行', group: 'life'},
  computing: {zh: '计算', group: 'life'}, controlling: {zh: '操控', group: 'life'}, asking: {zh: '等你', group: 'life'},
  blocked: {zh: '阻塞', group: 'life'}, finished: {zh: '完成', group: 'life'}, error: {zh: '出错', group: 'life'},
  sleeping: {zh: '睡着', group: 'life'}, waking: {zh: '醒来', group: 'life'},

  happy: {zh: '开心', group: 'mood'}, excited: {zh: '兴奋', group: 'mood'}, laughing: {zh: '大笑', group: 'mood'},
  proud: {zh: '得意', group: 'mood'}, curious: {zh: '好奇', group: 'mood'}, playful: {zh: '调皮', group: 'mood'},
  shy: {zh: '害羞', group: 'mood'}, surprised: {zh: '惊讶', group: 'mood'}, suspicious: {zh: '怀疑', group: 'mood'},
  angry: {zh: '生气', group: 'mood'}, confused: {zh: '困惑', group: 'mood'}, sad: {zh: '难过', group: 'mood'},
  drowsy: {zh: '犯困', group: 'mood'}, bored: {zh: '无聊', group: 'mood'}, scared: {zh: '害怕', group: 'mood'},
  celebrating: {zh: '庆祝', group: 'mood'}, approving: {zh: '赞同', group: 'mood'}, loving: {zh: '喜欢', group: 'mood'},

  orbit: {zh: '环绕', group: 'signal'}, radar: {zh: '雷达', group: 'signal'}, progress: {zh: '进度', group: 'signal'},
  loading: {zh: '加载', group: 'signal'}, spawning: {zh: '生成', group: 'signal'}, dictating: {zh: '听写', group: 'signal'},
  sending: {zh: '发送', group: 'signal'}, receiving: {zh: '接收', group: 'signal'}, uploading: {zh: '上传', group: 'signal'},
  writing: {zh: '书写', group: 'signal'}, alerting: {zh: '警报', group: 'signal'}, bouncing: {zh: '弹跳', group: 'signal'},
  'powering-down': {zh: '关机', group: 'signal'},

  humming: {zh: '哼歌', group: 'product'}, notifying: {zh: '有通知', group: 'product'}, dragging: {zh: '被拎起', group: 'product'},
  greeting: {zh: '打招呼', group: 'product'},

  logo: {zh: '标志', group: 'brand'}, showcase: {zh: '表演', group: 'brand'}, turntable: {zh: '转台', group: 'brand'},
};

/** Other names products use for the same states. */
export const ALIASES = {waiting: 'asking', failed: 'error', celebrate: 'celebrating', pending: 'thinking', done: 'finished', love: 'loving'};
export const resolveState = name => (STATES[name] ? name : ALIASES[name] || null);
