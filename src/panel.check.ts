import { defineCheck, hostError } from 'orca/testing'
import type { JsonValue } from 'orca'
import type { CheckPreviewSeed } from './panel'
import { MAX_DRAFT_LENGTH } from './model'

const NOW = 1_765_320_000_000
const MIN = 60_000

const SAMPLE_DRAFT_1 = {
  id: 'd-1',
  text: 'skills 目录的链接检查完以后，记得把 README 里的安装命令也顺手对一下。',
  parkedAt: NOW - 14 * MIN,
  updatedAt: NOW - 14 * MIN
}

const SAMPLE_DRAFT_2_COPIED = {
  id: 'd-2',
  text: '回头发完这条，去看看 worker 的 pbcopy UTF-8 环境变量测试是否覆盖了 emoji 😀。',
  parkedAt: NOW - 28 * MIN,
  updatedAt: NOW - 28 * MIN,
  copiedAt: NOW - 9 * MIN
}

const SAMPLE_DRAFT_3 = {
  id: 'd-3',
  text: '把最近删除上限 20 条和撤销快照的边界用例也补进评审清单。',
  parkedAt: NOW - 45 * MIN,
  updatedAt: NOW - 45 * MIN
}

const DELETED_ITEMS = [
  {
    id: 'del-1',
    text: '先跑一遍 orca plugin validate，再确认 inspect 输出只有 storage:own。',
    parkedAt: NOW - 90 * MIN,
    deletedAt: NOW - 5 * MIN
  },
  {
    id: 'del-2',
    text: '状态栏悬停文案要保留 On Deck 原文，不做翻译。',
    parkedAt: NOW - 120 * MIN,
    deletedAt: NOW - 18 * MIN
  }
]

const LONG_DRAFT_LINES = Array.from(
  { length: 30 },
  (_, idx) => `Line ${String(idx + 1).padStart(2, '0')}: ${'长草稿内容测试'.repeat(24)}`
)
const LONG_DRAFT_TEXT = LONG_DRAFT_LINES.join('\n').slice(0, MAX_DRAFT_LENGTH)

const MANY_DRAFTS = [
  {
    id: 'd-long',
    text: LONG_DRAFT_TEXT,
    parkedAt: NOW - MIN,
    updatedAt: NOW - MIN
  },
  ...Array.from({ length: 15 }, (_, idx) => ({
    id: `d-many-${idx + 1}`,
    text: `第 ${idx + 1} 条停放草稿：检查插件在不同场景下的滚动与状态切换表现。`,
    parkedAt: NOW - (idx + 2) * 5 * MIN,
    updatedAt: NOW - (idx + 2) * 5 * MIN,
    ...(idx === 2 ? { copiedAt: NOW - 3 * MIN } : {})
  }))
]

function seed(preview: CheckPreviewSeed): { plugin: Record<string, unknown> } {
  return {
    plugin: {
      __checkPreview: {
        now: NOW,
        ...preview
      }
    }
  }
}

export default defineCheck({
  p01_loading: {
    capabilities: ['storage:own'],
    persisted: seed({ forceLoading: true })
  },

  p02_load_failed: {
    capabilities: ['storage:own'],
    results: {
      'storage.get': () => {
        throw hostError('unavailable', 'Plugin storage is temporarily unavailable')
      }
    },
    persisted: seed({})
  },

  p03_corrupt_data: {
    capabilities: ['storage:own'],
    storage: {
      drafts: { v: 9 } as unknown as JsonValue
    },
    persisted: seed({})
  },

  p04_empty: {
    capabilities: ['storage:own'],
    storage: {},
    persisted: seed({})
  },

  p05_typing_saved: {
    capabilities: ['storage:own'],
    storage: {
      compose: {
        v: 1,
        text: '记下待会儿要问的问题：发布前需不需要再跑一次 inspect？',
        updatedAt: NOW - 10_000
      },
      drafts: {
        v: 1,
        items: [SAMPLE_DRAFT_1],
        deleted: []
      }
    },
    persisted: seed({})
  },

  p07_just_parked: {
    capabilities: ['storage:own'],
    storage: {
      compose: {
        v: 1,
        text: '',
        updatedAt: NOW
      },
      drafts: {
        v: 1,
        items: [
          {
            id: 'd-new',
            text: '刚刚停放的新草稿，排在最上面。',
            parkedAt: NOW,
            updatedAt: NOW
          },
          SAMPLE_DRAFT_1
        ],
        deleted: []
      }
    },
    persisted: seed({})
  },

  p09_copied: {
    capabilities: ['storage:own'],
    storage: {
      drafts: {
        v: 1,
        items: [
          SAMPLE_DRAFT_1,
          { ...SAMPLE_DRAFT_2_COPIED, copiedAt: NOW },
          SAMPLE_DRAFT_3
        ],
        deleted: []
      }
    },
    persisted: seed({
      notice: {
        kind: 'copied',
        preview: '回头发完这条，去看看 wor…',
        canUndo: false
      }
    })
  },

  p10_copy_failed: {
    capabilities: ['storage:own'],
    storage: {
      drafts: {
        v: 1,
        items: [SAMPLE_DRAFT_1, SAMPLE_DRAFT_2_COPIED],
        deleted: []
      }
    },
    requests: {
      copy: { ok: false }
    },
    persisted: seed({
      copyFailedId: SAMPLE_DRAFT_1.id
    })
  },

  p11_deleted_undo: {
    capabilities: ['storage:own'],
    storage: {
      drafts: {
        v: 1,
        items: [SAMPLE_DRAFT_1, SAMPLE_DRAFT_3],
        deleted: [
          {
            id: SAMPLE_DRAFT_2_COPIED.id,
            text: SAMPLE_DRAFT_2_COPIED.text,
            parkedAt: SAMPLE_DRAFT_2_COPIED.parkedAt,
            deletedAt: NOW
          }
        ]
      }
    },
    persisted: seed({
      notice: {
        kind: 'deleted',
        preview: '回头发完这条，去看看 wor…',
        canUndo: true
      },
      hasUndo: true
    })
  },

  p12_clear_copied: {
    capabilities: ['storage:own'],
    storage: {
      drafts: {
        v: 1,
        items: [SAMPLE_DRAFT_1],
        deleted: DELETED_ITEMS
      }
    },
    persisted: seed({
      notice: {
        kind: 'cleared',
        count: 2,
        canUndo: true
      },
      hasUndo: true
    })
  },

  p14_recently_deleted: {
    capabilities: ['storage:own'],
    storage: {
      drafts: {
        v: 1,
        items: [SAMPLE_DRAFT_1],
        deleted: DELETED_ITEMS
      }
    },
    persisted: seed({
      recentlyDeletedOpen: true
    })
  },

  p15_editing: {
    capabilities: ['storage:own'],
    storage: {
      drafts: {
        v: 1,
        items: [SAMPLE_DRAFT_1, SAMPLE_DRAFT_2_COPIED, SAMPLE_DRAFT_3],
        deleted: []
      }
    },
    persisted: seed({
      editingId: SAMPLE_DRAFT_3.id
    })
  },

  p17_save_failed: {
    capabilities: ['storage:own'],
    storage: {
      compose: {
        v: 1,
        text: '没保存上的文字仍然保留在这里，不会丢失。',
        updatedAt: NOW - 5_000
      },
      drafts: {
        v: 1,
        items: [SAMPLE_DRAFT_1],
        deleted: []
      }
    },
    persisted: seed({
      composerSaveError: true
    })
  },

  p18_long_and_many_drafts: {
    capabilities: ['storage:own'],
    storage: {
      drafts: {
        v: 1,
        items: MANY_DRAFTS,
        deleted: []
      }
    },
    persisted: seed({})
  },

  p2_worker_parked_refresh: {
    capabilities: ['storage:own'],
    storage: {
      drafts: {
        v: 1,
        items: [SAMPLE_DRAFT_1],
        deleted: []
      },
      [`inbox.${NOW}-w-park-1`]: {
        v: 1,
        op: 'park',
        id: 'w-park-1',
        text: '从状态栏停放的剪贴板草稿，打开面板后已自动合并到列表顶部。',
        at: NOW
      }
    },
    persisted: seed({})
  }
})
