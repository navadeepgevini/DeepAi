import os
import json
from datetime import datetime, timezone
from functools import wraps

from flask import Flask, render_template, request, redirect, url_for, session, Response, stream_with_context, jsonify
from groq import Groq
from dotenv import load_dotenv

import firebase_admin
from firebase_admin import credentials, auth as firebase_auth, firestore

load_dotenv()

app = Flask(__name__)
app.config['SECRET_KEY'] = os.environ.get('SECRET_KEY', 'dev-secret-key-change-in-prod')

# ── Firebase Admin SDK init ──────────────────────────────────────────────────
# Place your downloaded service account JSON in the project root and set the
# FIREBASE_SERVICE_ACCOUNT_PATH variable in .env (e.g. firebase-service-account.json)
_sa_path = os.environ.get('FIREBASE_SERVICE_ACCOUNT_PATH', 'firebase-service-account.json')
cred = credentials.Certificate(_sa_path)
firebase_admin.initialize_app(cred)
db = firestore.client()

groq_client = Groq(api_key=os.environ.get('GROQ_API_KEY'))
MODEL = 'llama-3.3-70b-versatile'

# ── Auth helpers ─────────────────────────────────────────────────────────────

def firebase_required(f):
    """Decorator: require a valid Firebase session (uid stored in Flask session)."""
    @wraps(f)
    def decorated(*args, **kwargs):
        if 'uid' not in session:
            if request.is_json or request.headers.get('Accept') == 'text/event-stream':
                return jsonify({'error': 'Unauthorized'}), 401
            return redirect(url_for('login'))
        return f(*args, **kwargs)
    return decorated


def _user_conv_ref(uid, conv_id=None):
    """Return a Firestore reference for a user's conversations (or a specific one)."""
    ref = db.collection('users').document(uid).collection('conversations')
    return ref.document(conv_id) if conv_id else ref


def _conv_msg_ref(uid, conv_id):
    """Return the messages sub-collection reference."""
    return _user_conv_ref(uid, conv_id).collection('messages')


# ── Session / Auth Routes ─────────────────────────────────────────────────────

@app.route('/')
def index():
    if 'uid' in session:
        return redirect(url_for('chat'))
    return redirect(url_for('login'))


@app.route('/login')
def login():
    if 'uid' in session:
        return redirect(url_for('chat'))
    return render_template('login.html', mode='login')


@app.route('/signup')
def signup():
    if 'uid' in session:
        return redirect(url_for('chat'))
    return render_template('login.html', mode='signup')


@app.route('/api/session', methods=['POST'])
def create_session():
    """Called by the frontend after Firebase sign-in to exchange an ID token for a Flask session."""
    id_token = request.get_json(silent=True, force=True).get('idToken', '')
    if not id_token:
        return jsonify({'error': 'No token provided'}), 400
    try:
        decoded = firebase_auth.verify_id_token(id_token)
        session['uid'] = decoded['uid']
        session['email'] = decoded.get('email', '')
        session['display_name'] = decoded.get('name', decoded.get('email', 'User').split('@')[0])
        return jsonify({'ok': True})
    except Exception as e:
        return jsonify({'error': str(e)}), 401


@app.route('/logout')
@firebase_required
def logout():
    session.clear()
    return redirect(url_for('login'))


@app.route('/api/logout', methods=['POST'])
def api_logout():
    session.clear()
    return jsonify({'ok': True})


# ── Chat Page ─────────────────────────────────────────────────────────────────

@app.route('/chat')
@firebase_required
def chat():
    uid = session['uid']
    conv_docs = (
        _user_conv_ref(uid)
        .order_by('created_at', direction=firestore.Query.DESCENDING)
        .stream()
    )
    conversations = [{'id': d.id, **d.to_dict()} for d in conv_docs]
    user = {
        'username': session.get('display_name', 'User'),
        'email': session.get('email', ''),
    }
    return render_template('chat.html', conversations=conversations, user=user)


# ── Conversation API ──────────────────────────────────────────────────────────

@app.route('/api/conversations', methods=['POST'])
@firebase_required
def new_conversation():
    uid = session['uid']
    now = datetime.now(timezone.utc)
    conv_ref = _user_conv_ref(uid).add({
        'title': 'New Chat',
        'created_at': now,
    })
    # conv_ref is a tuple (update_time, DocumentReference)
    doc_ref = conv_ref[1]
    return jsonify({'id': doc_ref.id, 'title': 'New Chat'})


@app.route('/api/conversations/<string:conv_id>', methods=['DELETE'])
@firebase_required
def delete_conversation(conv_id):
    uid = session['uid']
    # Delete all messages first
    msgs = _conv_msg_ref(uid, conv_id).stream()
    for m in msgs:
        m.reference.delete()
    _user_conv_ref(uid, conv_id).delete()
    return jsonify({'ok': True})


@app.route('/api/conversations/<string:conv_id>/messages')
@firebase_required
def get_messages(conv_id):
    uid = session['uid']
    conv_doc = _user_conv_ref(uid, conv_id).get()
    if not conv_doc.exists:
        return jsonify({'error': 'Not found'}), 404
    conv_data = conv_doc.to_dict()
    msgs_docs = _conv_msg_ref(uid, conv_id).order_by('created_at').stream()
    msgs = [{'role': m.to_dict()['role'], 'content': m.to_dict()['content']} for m in msgs_docs]
    return jsonify({'title': conv_data.get('title', 'Chat'), 'messages': msgs})


# ── Streaming Chat API ────────────────────────────────────────────────────────

@app.route('/api/chat', methods=['POST'])
@firebase_required
def stream_chat():
    uid = session['uid']
    data = request.get_json()
    conv_id = data.get('conversation_id')
    user_message = data.get('message', '').strip()

    if not user_message:
        return jsonify({'error': 'Empty message'}), 400

    now = datetime.now(timezone.utc)

    # Get or create conversation
    if conv_id:
        conv_doc = _user_conv_ref(uid, conv_id).get()
        if not conv_doc.exists:
            return jsonify({'error': 'Conversation not found'}), 404
        conv_data = conv_doc.to_dict()
        conv_title = conv_data.get('title', 'New Chat')
    else:
        conv_title = user_message[:60]
        conv_ref_tuple = _user_conv_ref(uid).add({
            'title': conv_title,
            'created_at': now,
        })
        conv_id = conv_ref_tuple[1].id

    # Update title if it's still 'New Chat'
    conv_snap = _user_conv_ref(uid, conv_id).get()
    if conv_snap.to_dict().get('title') in ('New Chat', None, ''):
        _user_conv_ref(uid, conv_id).update({'title': user_message[:60]})
        conv_title = user_message[:60]

    # Save user message
    _conv_msg_ref(uid, conv_id).add({
        'role': 'user',
        'content': user_message,
        'created_at': now,
    })

    # Build history for Groq
    msgs_docs = _conv_msg_ref(uid, conv_id).order_by('created_at').stream()
    history = [{'role': m.to_dict()['role'], 'content': m.to_dict()['content']} for m in msgs_docs]

    def generate():
        full_response = ''

        # Flush padding for Windows/Werkzeug
        yield ':' + ' ' * 2048 + '\n\n'

        # Send meta event
        yield f"data: {json.dumps({'type': 'meta', 'conversation_id': conv_id, 'title': conv_title})}\n\n"

        try:
            stream = groq_client.chat.completions.create(
                model=MODEL,
                messages=[
                    {
                        'role': 'system',
                        'content': (
                            'You are a helpful, knowledgeable AI assistant. '
                            'Format code with proper markdown code blocks (```language). '
                            'Be concise, accurate, and friendly.'
                        )
                    },
                    *history
                ],
                stream=True,
                max_tokens=4096,
                temperature=0.7,
            )
            for chunk in stream:
                token = chunk.choices[0].delta.content or ''
                if token:
                    full_response += token
                    yield f"data: {json.dumps({'type': 'token', 'content': token})}\n\n"

        except Exception as e:
            yield f"data: {json.dumps({'type': 'error', 'content': str(e)})}\n\n"
            return

        # Save assistant reply to Firestore
        _conv_msg_ref(uid, conv_id).add({
            'role': 'assistant',
            'content': full_response,
            'created_at': datetime.now(timezone.utc),
        })
        yield f"data: {json.dumps({'type': 'done'})}\n\n"

    return Response(
        stream_with_context(generate()),
        mimetype='text/event-stream',
        headers={
            'Cache-Control': 'no-cache, no-transform',
            'X-Accel-Buffering': 'no',
            'Content-Type': 'text/event-stream; charset=utf-8',
            'Transfer-Encoding': 'chunked',
        }
    )


# ── Startup ───────────────────────────────────────────────────────────────────

if __name__ == '__main__':
    app.run(debug=True, port=5000, threaded=True, use_reloader=False)
