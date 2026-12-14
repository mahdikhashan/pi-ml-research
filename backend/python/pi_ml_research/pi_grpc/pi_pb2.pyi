from google.protobuf.internal import containers as _containers
from google.protobuf import descriptor as _descriptor
from google.protobuf import message as _message
from collections.abc import Iterable as _Iterable, Mapping as _Mapping
from typing import ClassVar as _ClassVar, Optional as _Optional, Union as _Union

DESCRIPTOR: _descriptor.FileDescriptor

class Empty(_message.Message):
    __slots__ = ()
    def __init__(self) -> None: ...

class Model(_message.Message):
    __slots__ = ("provider", "id", "reasoning", "excluded_providers")
    PROVIDER_FIELD_NUMBER: _ClassVar[int]
    ID_FIELD_NUMBER: _ClassVar[int]
    REASONING_FIELD_NUMBER: _ClassVar[int]
    EXCLUDED_PROVIDERS_FIELD_NUMBER: _ClassVar[int]
    provider: str
    id: str
    reasoning: str
    excluded_providers: _containers.RepeatedScalarFieldContainer[str]
    def __init__(self, provider: _Optional[str] = ..., id: _Optional[str] = ..., reasoning: _Optional[str] = ..., excluded_providers: _Optional[_Iterable[str]] = ...) -> None: ...

class Usage(_message.Message):
    __slots__ = ("input", "output", "cache_read", "cache_write", "turns", "tool_calls")
    INPUT_FIELD_NUMBER: _ClassVar[int]
    OUTPUT_FIELD_NUMBER: _ClassVar[int]
    CACHE_READ_FIELD_NUMBER: _ClassVar[int]
    CACHE_WRITE_FIELD_NUMBER: _ClassVar[int]
    TURNS_FIELD_NUMBER: _ClassVar[int]
    TOOL_CALLS_FIELD_NUMBER: _ClassVar[int]
    input: int
    output: int
    cache_read: int
    cache_write: int
    turns: int
    tool_calls: int
    def __init__(self, input: _Optional[int] = ..., output: _Optional[int] = ..., cache_read: _Optional[int] = ..., cache_write: _Optional[int] = ..., turns: _Optional[int] = ..., tool_calls: _Optional[int] = ...) -> None: ...

class CompleteRequest(_message.Message):
    __slots__ = ("agent", "system_prompt", "content", "json_schema", "model", "allowed_tools", "research", "api", "run_id", "timeout_ms")
    AGENT_FIELD_NUMBER: _ClassVar[int]
    SYSTEM_PROMPT_FIELD_NUMBER: _ClassVar[int]
    CONTENT_FIELD_NUMBER: _ClassVar[int]
    JSON_SCHEMA_FIELD_NUMBER: _ClassVar[int]
    MODEL_FIELD_NUMBER: _ClassVar[int]
    ALLOWED_TOOLS_FIELD_NUMBER: _ClassVar[int]
    RESEARCH_FIELD_NUMBER: _ClassVar[int]
    API_FIELD_NUMBER: _ClassVar[int]
    RUN_ID_FIELD_NUMBER: _ClassVar[int]
    TIMEOUT_MS_FIELD_NUMBER: _ClassVar[int]
    agent: str
    system_prompt: str
    content: str
    json_schema: str
    model: Model
    allowed_tools: _containers.RepeatedScalarFieldContainer[str]
    research: str
    api: str
    run_id: str
    timeout_ms: int
    def __init__(self, agent: _Optional[str] = ..., system_prompt: _Optional[str] = ..., content: _Optional[str] = ..., json_schema: _Optional[str] = ..., model: _Optional[_Union[Model, _Mapping]] = ..., allowed_tools: _Optional[_Iterable[str]] = ..., research: _Optional[str] = ..., api: _Optional[str] = ..., run_id: _Optional[str] = ..., timeout_ms: _Optional[int] = ...) -> None: ...

class CompleteResponse(_message.Message):
    __slots__ = ("json", "provider", "model", "cost_usd", "duration_ms", "usage", "attempts")
    JSON_FIELD_NUMBER: _ClassVar[int]
    PROVIDER_FIELD_NUMBER: _ClassVar[int]
    MODEL_FIELD_NUMBER: _ClassVar[int]
    COST_USD_FIELD_NUMBER: _ClassVar[int]
    DURATION_MS_FIELD_NUMBER: _ClassVar[int]
    USAGE_FIELD_NUMBER: _ClassVar[int]
    ATTEMPTS_FIELD_NUMBER: _ClassVar[int]
    json: str
    provider: str
    model: str
    cost_usd: float
    duration_ms: int
    usage: Usage
    attempts: int
    def __init__(self, json: _Optional[str] = ..., provider: _Optional[str] = ..., model: _Optional[str] = ..., cost_usd: _Optional[float] = ..., duration_ms: _Optional[int] = ..., usage: _Optional[_Union[Usage, _Mapping]] = ..., attempts: _Optional[int] = ...) -> None: ...

class McpServer(_message.Message):
    __slots__ = ("name", "command", "args", "env", "description")
    class EnvEntry(_message.Message):
        __slots__ = ("key", "value")
        KEY_FIELD_NUMBER: _ClassVar[int]
        VALUE_FIELD_NUMBER: _ClassVar[int]
        key: str
        value: str
        def __init__(self, key: _Optional[str] = ..., value: _Optional[str] = ...) -> None: ...
    NAME_FIELD_NUMBER: _ClassVar[int]
    COMMAND_FIELD_NUMBER: _ClassVar[int]
    ARGS_FIELD_NUMBER: _ClassVar[int]
    ENV_FIELD_NUMBER: _ClassVar[int]
    DESCRIPTION_FIELD_NUMBER: _ClassVar[int]
    name: str
    command: str
    args: _containers.RepeatedScalarFieldContainer[str]
    env: _containers.ScalarMap[str, str]
    description: str
    def __init__(self, name: _Optional[str] = ..., command: _Optional[str] = ..., args: _Optional[_Iterable[str]] = ..., env: _Optional[_Mapping[str, str]] = ..., description: _Optional[str] = ...) -> None: ...

class Image(_message.Message):
    __slots__ = ("mime_type", "data")
    MIME_TYPE_FIELD_NUMBER: _ClassVar[int]
    DATA_FIELD_NUMBER: _ClassVar[int]
    mime_type: str
    data: bytes
    def __init__(self, mime_type: _Optional[str] = ..., data: _Optional[bytes] = ...) -> None: ...

class PromptRequest(_message.Message):
    __slots__ = ("chat_id", "research", "api", "system_prompt", "model", "text", "images", "state_path", "cwd", "mcp_servers", "claude_path", "disabled_tools", "on_demand_mcp_servers", "mcp_auto_on", "approved_mcp_servers")
    CHAT_ID_FIELD_NUMBER: _ClassVar[int]
    RESEARCH_FIELD_NUMBER: _ClassVar[int]
    API_FIELD_NUMBER: _ClassVar[int]
    SYSTEM_PROMPT_FIELD_NUMBER: _ClassVar[int]
    MODEL_FIELD_NUMBER: _ClassVar[int]
    TEXT_FIELD_NUMBER: _ClassVar[int]
    IMAGES_FIELD_NUMBER: _ClassVar[int]
    STATE_PATH_FIELD_NUMBER: _ClassVar[int]
    CWD_FIELD_NUMBER: _ClassVar[int]
    MCP_SERVERS_FIELD_NUMBER: _ClassVar[int]
    CLAUDE_PATH_FIELD_NUMBER: _ClassVar[int]
    DISABLED_TOOLS_FIELD_NUMBER: _ClassVar[int]
    ON_DEMAND_MCP_SERVERS_FIELD_NUMBER: _ClassVar[int]
    MCP_AUTO_ON_FIELD_NUMBER: _ClassVar[int]
    APPROVED_MCP_SERVERS_FIELD_NUMBER: _ClassVar[int]
    chat_id: str
    research: str
    api: str
    system_prompt: str
    model: Model
    text: str
    images: _containers.RepeatedCompositeFieldContainer[Image]
    state_path: str
    cwd: str
    mcp_servers: _containers.RepeatedCompositeFieldContainer[McpServer]
    claude_path: str
    disabled_tools: _containers.RepeatedScalarFieldContainer[str]
    on_demand_mcp_servers: _containers.RepeatedCompositeFieldContainer[McpServer]
    mcp_auto_on: bool
    approved_mcp_servers: _containers.RepeatedScalarFieldContainer[str]
    def __init__(self, chat_id: _Optional[str] = ..., research: _Optional[str] = ..., api: _Optional[str] = ..., system_prompt: _Optional[str] = ..., model: _Optional[_Union[Model, _Mapping]] = ..., text: _Optional[str] = ..., images: _Optional[_Iterable[_Union[Image, _Mapping]]] = ..., state_path: _Optional[str] = ..., cwd: _Optional[str] = ..., mcp_servers: _Optional[_Iterable[_Union[McpServer, _Mapping]]] = ..., claude_path: _Optional[str] = ..., disabled_tools: _Optional[_Iterable[str]] = ..., on_demand_mcp_servers: _Optional[_Iterable[_Union[McpServer, _Mapping]]] = ..., mcp_auto_on: _Optional[bool] = ..., approved_mcp_servers: _Optional[_Iterable[str]] = ...) -> None: ...

class ChatRef(_message.Message):
    __slots__ = ("chat_id",)
    CHAT_ID_FIELD_NUMBER: _ClassVar[int]
    chat_id: str
    def __init__(self, chat_id: _Optional[str] = ...) -> None: ...

class SteerRequest(_message.Message):
    __slots__ = ("chat_id", "text")
    CHAT_ID_FIELD_NUMBER: _ClassVar[int]
    TEXT_FIELD_NUMBER: _ClassVar[int]
    chat_id: str
    text: str
    def __init__(self, chat_id: _Optional[str] = ..., text: _Optional[str] = ...) -> None: ...

class SteerResponse(_message.Message):
    __slots__ = ("accepted",)
    ACCEPTED_FIELD_NUMBER: _ClassVar[int]
    accepted: bool
    def __init__(self, accepted: _Optional[bool] = ...) -> None: ...

class ChatEvent(_message.Message):
    __slots__ = ("kind", "json")
    KIND_FIELD_NUMBER: _ClassVar[int]
    JSON_FIELD_NUMBER: _ClassVar[int]
    kind: str
    json: str
    def __init__(self, kind: _Optional[str] = ..., json: _Optional[str] = ...) -> None: ...

class ModelInfo(_message.Message):
    __slots__ = ("id", "name", "reasoning", "thinking_levels", "free")
    ID_FIELD_NUMBER: _ClassVar[int]
    NAME_FIELD_NUMBER: _ClassVar[int]
    REASONING_FIELD_NUMBER: _ClassVar[int]
    THINKING_LEVELS_FIELD_NUMBER: _ClassVar[int]
    FREE_FIELD_NUMBER: _ClassVar[int]
    id: str
    name: str
    reasoning: bool
    thinking_levels: _containers.RepeatedScalarFieldContainer[str]
    free: bool
    def __init__(self, id: _Optional[str] = ..., name: _Optional[str] = ..., reasoning: _Optional[bool] = ..., thinking_levels: _Optional[_Iterable[str]] = ..., free: _Optional[bool] = ...) -> None: ...

class ProviderInfo(_message.Message):
    __slots__ = ("id", "name", "api_key", "configured", "auth_source", "models", "sign_in", "sign_in_label", "signed_in", "free_models")
    ID_FIELD_NUMBER: _ClassVar[int]
    NAME_FIELD_NUMBER: _ClassVar[int]
    API_KEY_FIELD_NUMBER: _ClassVar[int]
    CONFIGURED_FIELD_NUMBER: _ClassVar[int]
    AUTH_SOURCE_FIELD_NUMBER: _ClassVar[int]
    MODELS_FIELD_NUMBER: _ClassVar[int]
    SIGN_IN_FIELD_NUMBER: _ClassVar[int]
    SIGN_IN_LABEL_FIELD_NUMBER: _ClassVar[int]
    SIGNED_IN_FIELD_NUMBER: _ClassVar[int]
    FREE_MODELS_FIELD_NUMBER: _ClassVar[int]
    id: str
    name: str
    api_key: bool
    configured: bool
    auth_source: str
    models: _containers.RepeatedCompositeFieldContainer[ModelInfo]
    sign_in: bool
    sign_in_label: str
    signed_in: bool
    free_models: int
    def __init__(self, id: _Optional[str] = ..., name: _Optional[str] = ..., api_key: _Optional[bool] = ..., configured: _Optional[bool] = ..., auth_source: _Optional[str] = ..., models: _Optional[_Iterable[_Union[ModelInfo, _Mapping]]] = ..., sign_in: _Optional[bool] = ..., sign_in_label: _Optional[str] = ..., signed_in: _Optional[bool] = ..., free_models: _Optional[int] = ...) -> None: ...

class ListProvidersResponse(_message.Message):
    __slots__ = ("providers",)
    PROVIDERS_FIELD_NUMBER: _ClassVar[int]
    providers: _containers.RepeatedCompositeFieldContainer[ProviderInfo]
    def __init__(self, providers: _Optional[_Iterable[_Union[ProviderInfo, _Mapping]]] = ...) -> None: ...

class RefreshModelsResponse(_message.Message):
    __slots__ = ("errors", "providers")
    class ErrorsEntry(_message.Message):
        __slots__ = ("key", "value")
        KEY_FIELD_NUMBER: _ClassVar[int]
        VALUE_FIELD_NUMBER: _ClassVar[int]
        key: str
        value: str
        def __init__(self, key: _Optional[str] = ..., value: _Optional[str] = ...) -> None: ...
    ERRORS_FIELD_NUMBER: _ClassVar[int]
    PROVIDERS_FIELD_NUMBER: _ClassVar[int]
    errors: _containers.ScalarMap[str, str]
    providers: _containers.RepeatedCompositeFieldContainer[ProviderInfo]
    def __init__(self, errors: _Optional[_Mapping[str, str]] = ..., providers: _Optional[_Iterable[_Union[ProviderInfo, _Mapping]]] = ...) -> None: ...

class McpStatusRequest(_message.Message):
    __slots__ = ("servers",)
    SERVERS_FIELD_NUMBER: _ClassVar[int]
    servers: _containers.RepeatedCompositeFieldContainer[McpServer]
    def __init__(self, servers: _Optional[_Iterable[_Union[McpServer, _Mapping]]] = ...) -> None: ...

class McpStatusResponse(_message.Message):
    __slots__ = ("status", "tools", "tool_names")
    class StatusEntry(_message.Message):
        __slots__ = ("key", "value")
        KEY_FIELD_NUMBER: _ClassVar[int]
        VALUE_FIELD_NUMBER: _ClassVar[int]
        key: str
        value: str
        def __init__(self, key: _Optional[str] = ..., value: _Optional[str] = ...) -> None: ...
    class ToolsEntry(_message.Message):
        __slots__ = ("key", "value")
        KEY_FIELD_NUMBER: _ClassVar[int]
        VALUE_FIELD_NUMBER: _ClassVar[int]
        key: str
        value: int
        def __init__(self, key: _Optional[str] = ..., value: _Optional[int] = ...) -> None: ...
    class ToolNamesEntry(_message.Message):
        __slots__ = ("key", "value")
        KEY_FIELD_NUMBER: _ClassVar[int]
        VALUE_FIELD_NUMBER: _ClassVar[int]
        key: str
        value: ToolNames
        def __init__(self, key: _Optional[str] = ..., value: _Optional[_Union[ToolNames, _Mapping]] = ...) -> None: ...
    STATUS_FIELD_NUMBER: _ClassVar[int]
    TOOLS_FIELD_NUMBER: _ClassVar[int]
    TOOL_NAMES_FIELD_NUMBER: _ClassVar[int]
    status: _containers.ScalarMap[str, str]
    tools: _containers.ScalarMap[str, int]
    tool_names: _containers.MessageMap[str, ToolNames]
    def __init__(self, status: _Optional[_Mapping[str, str]] = ..., tools: _Optional[_Mapping[str, int]] = ..., tool_names: _Optional[_Mapping[str, ToolNames]] = ...) -> None: ...

class ToolNames(_message.Message):
    __slots__ = ("names",)
    NAMES_FIELD_NUMBER: _ClassVar[int]
    names: _containers.RepeatedScalarFieldContainer[str]
    def __init__(self, names: _Optional[_Iterable[str]] = ...) -> None: ...

class Credentials(_message.Message):
    __slots__ = ("api_keys", "sign_ins")
    class ApiKeysEntry(_message.Message):
        __slots__ = ("key", "value")
        KEY_FIELD_NUMBER: _ClassVar[int]
        VALUE_FIELD_NUMBER: _ClassVar[int]
        key: str
        value: str
        def __init__(self, key: _Optional[str] = ..., value: _Optional[str] = ...) -> None: ...
    class SignInsEntry(_message.Message):
        __slots__ = ("key", "value")
        KEY_FIELD_NUMBER: _ClassVar[int]
        VALUE_FIELD_NUMBER: _ClassVar[int]
        key: str
        value: str
        def __init__(self, key: _Optional[str] = ..., value: _Optional[str] = ...) -> None: ...
    API_KEYS_FIELD_NUMBER: _ClassVar[int]
    SIGN_INS_FIELD_NUMBER: _ClassVar[int]
    api_keys: _containers.ScalarMap[str, str]
    sign_ins: _containers.ScalarMap[str, str]
    def __init__(self, api_keys: _Optional[_Mapping[str, str]] = ..., sign_ins: _Optional[_Mapping[str, str]] = ...) -> None: ...

class SignIns(_message.Message):
    __slots__ = ("sign_ins", "version")
    class SignInsEntry(_message.Message):
        __slots__ = ("key", "value")
        KEY_FIELD_NUMBER: _ClassVar[int]
        VALUE_FIELD_NUMBER: _ClassVar[int]
        key: str
        value: str
        def __init__(self, key: _Optional[str] = ..., value: _Optional[str] = ...) -> None: ...
    SIGN_INS_FIELD_NUMBER: _ClassVar[int]
    VERSION_FIELD_NUMBER: _ClassVar[int]
    sign_ins: _containers.ScalarMap[str, str]
    version: int
    def __init__(self, sign_ins: _Optional[_Mapping[str, str]] = ..., version: _Optional[int] = ...) -> None: ...

class ProviderRef(_message.Message):
    __slots__ = ("provider",)
    PROVIDER_FIELD_NUMBER: _ClassVar[int]
    provider: str
    def __init__(self, provider: _Optional[str] = ...) -> None: ...

class LoginRequest(_message.Message):
    __slots__ = ("provider",)
    PROVIDER_FIELD_NUMBER: _ClassVar[int]
    provider: str
    def __init__(self, provider: _Optional[str] = ...) -> None: ...

class LoginEvent(_message.Message):
    __slots__ = ("kind", "login_id", "message", "url", "user_code", "prompt_id", "secret")
    KIND_FIELD_NUMBER: _ClassVar[int]
    LOGIN_ID_FIELD_NUMBER: _ClassVar[int]
    MESSAGE_FIELD_NUMBER: _ClassVar[int]
    URL_FIELD_NUMBER: _ClassVar[int]
    USER_CODE_FIELD_NUMBER: _ClassVar[int]
    PROMPT_ID_FIELD_NUMBER: _ClassVar[int]
    SECRET_FIELD_NUMBER: _ClassVar[int]
    kind: str
    login_id: str
    message: str
    url: str
    user_code: str
    prompt_id: str
    secret: bool
    def __init__(self, kind: _Optional[str] = ..., login_id: _Optional[str] = ..., message: _Optional[str] = ..., url: _Optional[str] = ..., user_code: _Optional[str] = ..., prompt_id: _Optional[str] = ..., secret: _Optional[bool] = ...) -> None: ...

class LoginAnswer(_message.Message):
    __slots__ = ("login_id", "prompt_id", "value")
    LOGIN_ID_FIELD_NUMBER: _ClassVar[int]
    PROMPT_ID_FIELD_NUMBER: _ClassVar[int]
    VALUE_FIELD_NUMBER: _ClassVar[int]
    login_id: str
    prompt_id: str
    value: str
    def __init__(self, login_id: _Optional[str] = ..., prompt_id: _Optional[str] = ..., value: _Optional[str] = ...) -> None: ...

class HealthResponse(_message.Message):
    __slots__ = ("ok", "version", "subagents", "problems")
    OK_FIELD_NUMBER: _ClassVar[int]
    VERSION_FIELD_NUMBER: _ClassVar[int]
    SUBAGENTS_FIELD_NUMBER: _ClassVar[int]
    PROBLEMS_FIELD_NUMBER: _ClassVar[int]
    ok: bool
    version: str
    subagents: bool
    problems: _containers.RepeatedScalarFieldContainer[str]
    def __init__(self, ok: _Optional[bool] = ..., version: _Optional[str] = ..., subagents: _Optional[bool] = ..., problems: _Optional[_Iterable[str]] = ...) -> None: ...
